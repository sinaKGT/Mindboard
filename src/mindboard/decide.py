"""Decision trees (DESIGN.md 96): from a goal, one question at a time, to a
recommendation.

The person picks an answer or types one; the next question follows from the
whole path. The model writes the questions, the answers offered and the
recommendation, and everything it writes is checked here before it is shown:
its JSON is untrusted. Nothing is written to the board - the page does that,
through the op-log, when the person saves the tree.

Unfinished trees are kept in decisions.json beside the boards, so one can be
closed half-way and carried on later.
"""

import json
import re
import sqlite3
import threading
import time
from pathlib import Path
from typing import Callable, Optional

from . import retrieve
from .boards import board_meta, conn_for
from .db import now
from .paths import DataDir
from .search_index import card_words
from .tasks import json_reply

MAX_STEPS = 20           # questions in one tree
ENOUGH = 5               # from here on, finishing is always offered
MIN_ENOUGH = 3           # the model may say "enough" from here, not before
OPTIONS = 4              # answers offered at most; "type your own" is the page's
CARDS = 6                # of the person's own cards shown to the model
CARD_CHARS = 300
ASK_SECONDS = 40.0
CHECK_SECONDS = 12.0
END_SECONDS = 75
COMPARE_SECONDS = 40.0

ASK = """You help a person think a goal through, one question at a time, as a decision tree.
You are given the GOAL and the PATH so far: each question asked and the answer the person chose.

Reply with JSON only, no other text:
{"known": "...", "question": "...", "options": ["...", "...", "..."], "enough": false}

- known: in at most 15 words, what the path tells you about this person.
- question: the ONE next question whose answer would most change what you
  would recommend. It follows from the last answer and is about this goal,
  not goals in general. Short and plain, at most 15 words.
- When the path is empty, ask what gets in the way or what matters most to
  them - never for a fact, a number or a measurement.
- options: 3 or 4 answers a real person could give to exactly that question,
  each at most 6 words, clearly different from each other. Read the question,
  then each option as its reply: it must make sense. Not advice, not things
  to do unless the question asks what to do. No "other" or "not sure": the
  person can always type their own.
- Never ask what the path already answers, even in other words. Never offer
  an option the path has ruled out.
- The question must be sound:
  - it takes nothing for granted that the goal or the path does not say. Not
    "Why did your diet fail?" when no diet was mentioned; not "Which part do
    you want to keep?" when they never said they want to keep any;
  - it asks one thing, and does not hint at the answer you prefer;
  - where several answers can be true at once, ask for the main one: "What
    starts most of the arguments?", not "What causes the arguments?";
  - it does not treat one thing as the cause of another unless they said so.
- The options are all of one kind (all times, or all reasons), and no two say
  the same or cover each other: "2 or 3 times" and "4 or more", never "4 or
  more" and "almost every day". Every option fits the question's own words: "How soon?"
  is answered by a time.
- enough: true once you could give advice that fits this person and not
  just anyone with the goal; still write a question.
- CARDS, when given, are the person's own notes, found by search. Use what is
  about this goal, so you do not ask what they already wrote. Ignore the rest."""

CHECK = """You check one question of a decision tree, and the answers offered to it,
against the GOAL and the PATH that led there. Look for faults; do not be kind.

Reply with JSON only:
{"assumes": "...", "overlap": [[1, 2]], "bad": [3], "fault": "..."}

- assumes: what the question takes for granted about the person that neither
  the GOAL nor the PATH says, in at most 12 words, or "" when nothing.
- overlap: pairs of answers that say the same in other words, or where one
  covers the other ("most days" and "school nights"). When the question asks
  for the main one ("most", "main", "first"), different answers are not an
  overlap, even if each is partly true. [] when none.
- bad: the numbers of the answers that do not reply to the question's own
  words, or are of another kind than the rest (a reason among times), or are
  advice where the question asks for a fact. [] when none.
- fault: any other fault in at most 15 words, or "" when there is none: it
  asks what the path already answers; it asks two things; it pushes towards
  one answer; it calls one thing the cause of another without the person
  saying so; it goes against the path."""

COMPARE = """You compare two recommendations, A and B, that a person got from one GOAL by
answering one question in two ways.

Reply with JSON only:
{"depends": "...", "differ": [{"what": "...", "a": "...", "b": "..."}], "same": ["..."]}

- depends: what choosing between A and B depends on, in at most 10 words,
  ending the sentence "It depends on ...", said to the person as "you".
- differ: 1 or 2 points where A and B ask for different things. "what": the
  point in at most 3 words; "a" and "b": what each says, at most 10 words.
  Not their first step or what could go wrong: those are shown already.
- same: up to 3 things both A and B advise. [] when they share none.

Say only what A and B say. Never say which of them is better."""

END = """You read a person's GOAL and the PATH of questions and answers that led here,
and recommend what to do.

Reply with JSON only, no other text:
{"title": "...", "recommendation": "...", "summary": "...", "because": [{"step": 1, "why": "..."}],
 "hinge": {"step": 1, "if": "...", "then": "..."}, "risk": "...",
 "first_steps": ["..."], "cards": [1], "care": "..."}

- title: the recommendation in at most 8 words.
- recommendation: 2-3 sentences: one clear course of action for this person.
- summary: 1-2 sentences on what the person decided, only from the path, said to them as "you".
- because: 2-4 of the path's step numbers that shaped it, each with a short why.
- hinge: the ONE step whose answer this recommendation depends on most. "if": a
  different answer to that step's question, in at most 8 words; "then": what
  you would recommend instead, in one sentence. It must be a different course.
- risk: the likeliest way this recommendation goes wrong for this person, and
  the early sign of it, in one sentence. No percentages.
- first_steps: 3 to 5 small concrete things to do, the first one today.
- cards: the numbers of the CARDS you really used, or [] if none.
- care: one sentence when health, money or law means a professional should be
  asked, else "".
- Each why must follow from that step's answer: no cause, habit or feeling the
  person did not give, and no "everyone" or "always".
- Do not state facts about the person that are not in the path or the cards.
  Do not invent prices, statistics or product names."""

_lock = threading.RLock()    # reading too: Windows will not replace a file being read


class Changed(Exception):
    """This copy of the tree is older than the one kept."""


class DecideError(ValueError):
    """Said to the person as it is."""


class Stopped(DecideError):
    """The model was told to stop."""


# --------------------------------------------------------------- the trees --

def _path(dd: DataDir) -> Path:
    return dd.root / "decisions.json"


def load(dd: DataDir) -> list[dict]:
    with _lock:
        path = _path(dd)
        try:
            got = json.loads(path.read_text(encoding="utf-8"))
        except FileNotFoundError:
            return []
        except ValueError:                 # damaged: kept aside, so the next save does not write over it
            path.replace(path.with_name(f"decisions.damaged-{int(time.time())}.json"))
            return []
    return [t for t in got if isinstance(t, dict) and t.get("id")] if isinstance(got, list) else []


def _save(dd: DataDir, trees: list[dict]) -> None:
    path = _path(dd)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(trees, indent=1, ensure_ascii=False), encoding="utf-8")
    tmp.replace(path)


def _str(v, limit: int) -> str:
    return " ".join(str(v).split())[:limit] if isinstance(v, (str, int, float)) else ""


def clean_goal(v) -> str:
    goal = _str(v, 200)
    if not goal:
        raise DecideError("write what you want to decide")
    return goal


def clean_steps(v) -> list[dict]:
    """The path as the page sent it: each question, the answers offered, the
    one chosen, and how far to the side it stood (dx, for the drawing)."""
    out = []
    for s in v if isinstance(v, list) else []:
        s = s if isinstance(s, dict) else {}
        q, a = _str(s.get("question"), 300), _str(s.get("answer"), 300)
        if not q or not a:
            raise DecideError("a step of the tree is missing its question or answer")
        dx = s.get("dx")
        out.append({"question": q, "answer": a, "own": bool(s.get("own")),
                    "options": [o for o in (_str(x, 120) for x in (s.get("options") or [])[:OPTIONS]) if o],
                    "dx": max(-900, min(900, round(dx))) if isinstance(dx, (int, float)) else 0})
    if len(out) > MAX_STEPS:
        raise DecideError(f"a tree holds {MAX_STEPS} questions - finish this one")
    return out


def listing(dd: DataDir) -> list[dict]:
    """Every tree, the last touched first, each with its board's name and
    whether its group is still on that board - an undo takes it off again."""
    out, names = [], {}
    for t in sorted(load(dd), key=lambda t: t.get("updated", ""), reverse=True):
        bid = t.get("board", "")
        if bid not in names:
            names[bid] = board_meta(dd, bid)
        if names[bid] is None:
            continue
        saved = bool(t.get("group")) and conn_for(dd, bid).execute(
            "SELECT 1 FROM node WHERE id=?", (t["group"],)).fetchone() is not None
        out.append({**t, "board_title": names[bid]["title"], "saved": saved})
    return out


def put(dd: DataDir, board: str, tid: str, data: dict) -> dict:
    """A tree as it stands, new or carried on."""
    tree = clean_tree(board, tid, data)
    with _lock:
        trees = load(dd)
        old = next((t for t in trees if t["id"] == tid), None)
        if old is not None and old.get("board") != board:
            raise DecideError("that tree belongs to another board")
        # two windows can have it open: an older copy must not undo the newer one
        seen = data.get("updated")
        if seen and (old is None or old.get("updated") != seen):
            raise Changed("it was changed in another window")
        if old is not None:
            tree["updated"] = _later(old.get("updated", ""), tree["updated"])
        _save(dd, [t for t in trees if t["id"] != tid] + [tree])
    return tree


def _later(old: str, new: str) -> str:
    """A time after the last one, even for several saves in one second."""
    return new if new > old else old + "+"


def clean_tree(board: str, tid: str, data: dict) -> dict:
    if not re.fullmatch(r"[0-9A-Za-z]{26}", tid):
        raise DecideError("that is not a tree's id")
    path = clean_path(data)
    other = clean_other(data.get("other"), path["steps"])
    two = other is not None and path["result"] is not None and other["result"] is not None
    return {"id": tid, "board": board, "goal": clean_goal(data.get("goal")), **path,
            "other": other,
            "compare": clean_compare(data.get("compare")) if two else None,
            "chosen": two and data.get("chosen") is True,     # one of the two was chosen
            "group": _str(data.get("group"), 26) or None,     # where it was saved on the board
            "updated": now()}


def clean_path(data: dict) -> dict:
    nxt, result = data.get("next"), data.get("result")
    return {"steps": clean_steps(data.get("steps")),
            # the question already waiting, so carrying on needs no model
            "next": clean_question(nxt, [], least=0) if isinstance(nxt, dict) else None,
            "result": keep_result(result) if isinstance(result, dict) else None}


def clean_other(got, steps: list[dict]) -> Optional[dict]:
    """The second path of a "What if" (DESIGN.md 98): where it leaves the
    first (at), which side it is drawn on, and its own steps. It shares the
    steps before `at`, and gives another answer to that one question."""
    if not isinstance(got, dict):
        return None
    at, path = got.get("at"), clean_path(got)
    if (not isinstance(at, int) or isinstance(at, bool) or not 0 <= at < min(len(steps), len(path["steps"]))
            or path["steps"][at]["answer"] == steps[at]["answer"]):
        return None
    path["steps"] = steps[:at] + path["steps"][at:]
    return {"at": at, "left": got.get("left") is True, **path}


def delete(dd: DataDir, board: str, tid: str) -> bool:
    with _lock:
        trees = load(dd)
        kept = [t for t in trees if not (t["id"] == tid and t.get("board") == board)]
        if len(kept) < len(trees):
            _save(dd, kept)
        return len(kept) < len(trees)


def drop_board(dd: DataDir, board: str) -> None:
    """A deleted board takes its trees with it."""
    with _lock:
        trees = load(dd)
        kept = [t for t in trees if t.get("board") != board]
        if len(kept) < len(trees):
            _save(dd, kept)


def restore(dd: DataDir, incoming, replace: bool = False) -> int:
    """Trees from a backup: ones already here kept, or replaced with
    `replace`; those of a board that is not here are dropped."""
    present = set(dd.list_board_ids())
    with _lock:
        trees = {t["id"]: t for t in load(dd)}
        added = 0
        for t in incoming if isinstance(incoming, list) else []:
            if (not isinstance(t, dict) or not t.get("id") or t.get("board") not in present
                    or (t["id"] in trees and not replace)):
                continue
            try:
                tree = clean_tree(t["board"], str(t["id"]), t)
            except DecideError:
                continue
            trees[tree["id"]] = {**tree, "updated": _str(t.get("updated"), 40) or tree["updated"]}
            added += 1
        if added:
            _save(dd, list(trees.values()))
        return added


# ------------------------------------------------- the person's own cards --

def own_cards(dd: DataDir, conn: sqlite3.Connection, bid: str, goal: str, steps: list[dict],
              embedder=None, embed_model: str = "", reranker=None) -> list[dict]:
    """The board's cards nearest to the goal and the last answers. Search
    always finds something, so the prompt says to ignore what is not about
    the goal."""
    from .ask import board_index
    from .ops import read_graph

    graph = read_graph(conn, bid)
    nodes = {n["id"]: n for n in graph["nodes"]}
    if not nodes:
        return []
    query = " ".join([goal] + [f"{s['question']} {s['answer']}" for s in steps[-3:]])
    index = board_index(dd, conn, bid, nodes, embedder, embed_model, background=True)
    scored, _ = retrieve.score(index, query[:600], nodes, graph["edges"], embedder, reranker)
    out = []
    for i in retrieve.ranked(scored):
        n = nodes.get(i)
        if n is None or n.get("type") == "meta" or scored[i] <= 0:
            continue
        c = n.get("content") or {}
        text = " ".join(card_words(" ".join(str(c.get(k) or "") for k in ("text", "excerpt")), nodes).split())
        if not (n.get("title") or text):
            continue
        out.append({"id": i, "title": n.get("title") or "Untitled", "text": text[:CARD_CHARS]})
        if len(out) >= CARDS:
            break
    return out


# ------------------------------------------------------- what the model says --

# an answer that is no answer: the page has "type your own" for these
_EMPTY = re.compile(r"^(i'?m |i am )?(not (really )?sure|unsure|other|others|something else|none( of (these|the above))?"
                    r"|no idea|(i )?do(n'?t| not) know|n/?a|all of (these|the above)|it depends)\b", re.I)
_NO_FAULT = re.compile(r"^(none|no|no fault|nothing|n/?a|null|sound|ok|it is sound)?\W*$", re.I)
_SMALL = set("a an the is are was were be do does did you your i my me to of in on at for with and or it "
             "that this what which who when where how why have has had would could can will most".split())


def _words(text: str) -> set[str]:
    return {w for w in re.findall(r"[^\W_]+", text.lower()) if w not in _SMALL}


def same_question(a: str, b: str) -> bool:
    """The same question again, perhaps in another order: four fifths of the
    words that carry meaning are shared."""
    wa, wb = _words(a), _words(b)
    if not wa or not wb:
        return a.strip().lower() == b.strip().lower()
    return len(wa & wb) / len(wa | wb) >= 0.8


def clean_question(got: dict, steps: list[dict], least: int = 2) -> Optional[dict]:
    """The model's question with the answers worth offering, or None."""
    q = _str(got.get("question"), 200)
    if not q or any(same_question(q, s["question"]) for s in steps):
        return None
    options, seen = [], set()
    for o in got.get("options") if isinstance(got.get("options"), list) else []:
        o = _str(o, 80).rstrip(".").strip()
        if not o or _EMPTY.match(o) or o.lower() in seen:
            continue
        seen.add(o.lower())
        options.append(o)
    if len(options) < least:
        return None
    return {"question": q, "options": options[:OPTIONS], "enough": got.get("enough") is True}


def _shown(goal: str, steps: list[dict], cards: list[dict]) -> str:
    path = "\n".join(f"{i}. {s['question']} -> {s['answer']}" for i, s in enumerate(steps, 1))
    text = f"GOAL\n{goal}\n\nPATH\n{path or '(nothing yet)'}"
    if cards:
        text += "\n\nCARDS\n" + "\n".join(
            f"[{i}] {c['title']}" + (f": {c['text']}" if c["text"] else "") for i, c in enumerate(cards, 1))
    return text


def _fail(why: str) -> DecideError:
    if why == "stopped":
        return Stopped("stopped")
    return DecideError({"took too long": "The model took too long.",
                        "the model failed": "The local model could not run - the computer may be short of memory."}
                       .get(why, "The model did not give a usable answer."))


def read_check(got: dict, count: int) -> tuple[str, set[int]]:
    """What the check found: the question's fault, if any, and the numbers of
    the answers to take out - of two that overlap, the later one."""
    def said(key):
        t = _str(got.get(key), 160)
        return "" if _NO_FAULT.match(t) else t
    assumes, fault = said("assumes"), said("fault")
    if assumes:
        fault = f"it takes for granted: {assumes}" + (f"; {fault}" if fault else "")
    def nums(v):
        return [k for k in v if isinstance(k, int) and not isinstance(k, bool)
                and 1 <= k <= count] if isinstance(v, list) else []
    bad = set(nums(got.get("bad")))
    for pair in got.get("overlap") if isinstance(got.get("overlap"), list) else []:
        pair = sorted(set(nums(pair)))
        if len(pair) == 2 and not bad & set(pair):
            bad.add(pair[1])
    return fault, bad


def next_question(model, goal: str, steps: list[dict], cards: list[dict],
                  stop: Optional[Callable[[], bool]] = None) -> dict:
    """The next question and its answers. Tried twice: a repeat, a fault in
    its logic, too few answers, or answers that do not reply to it send it
    back once, saying what was wrong. Called with the question slot held."""
    if len(steps) >= MAX_STEPS:
        raise DecideError(f"a tree holds {MAX_STEPS} questions - finish this one")
    prompt = _shown(goal, steps, cards)
    best, why, wrong = None, "", ""
    for _ in range(2):
        got, why = json_reply(model, ASK, prompt + wrong, 350, ASK_SECONDS, stop=stop)
        if why == "stopped":
            raise _fail(why)
        q = clean_question(got, steps)
        if q is None:
            said = _str(got.get("question"), 200)
            wrong = ("\n\nYOUR LAST TRY\n" + (said or "(nothing)") + "\nIt repeated a question already on the path, "
                     "or had fewer than 3 real answers. Write a different question.")
            continue
        listed = "\n".join(f"{i}. {o}" for i, o in enumerate(q["options"], 1))
        verdict, cwhy = json_reply(model, CHECK, f"{_shown(goal, steps, [])}\n\nQUESTION\n{q['question']}\n\n"
                                   f"ANSWERS\n{listed}", 160, CHECK_SECONDS, stop=stop)
        if cwhy == "stopped":
            raise _fail(cwhy)
        fault, bad = read_check(verdict, len(q["options"]))
        good = [o for i, o in enumerate(q["options"], 1) if i not in bad]
        dropped = [o for i, o in enumerate(q["options"], 1) if i in bad]
        q["options"] = good      # even if few are left: the person can type their own
        # a weak question is kept in case the second try is worse
        score = (not fault, len(good))
        if best is None or score > best[0]:
            best = (score, q)
        if not fault and len(good) >= 3:
            break
        wrong = (f"\n\nYOUR LAST TRY\n{q['question']}\n{listed}\n"
                 + (f"These do not answer it, or overlap with another: {'; '.join(dropped)}. " if dropped else "")
                 + (f"The question is not sound: {fault}. " if fault else "")
                 + ("Write a sound question that follows from the path, " if fault else
                    "Keep the question and replace those answers, ")
                 + "with 3 or 4 answers that each reply to it.")
    if best is None:
        raise _fail(why)
    q = best[1]
    n = len(steps)
    q["enough"] = n >= ENOUGH or (n >= MIN_ENOUGH and q["enough"])
    return q


def clean_result(got: dict, steps: list[dict], cards: list[dict]) -> Optional[dict]:
    """The recommendation, holding only steps and cards that exist."""
    rec = _str(got.get("recommendation"), 900)
    if not rec:
        return None
    because, seen = [], set()
    for b in got.get("because") if isinstance(got.get("because"), list) else []:
        k, why = (b.get("step"), _str(b.get("why"), 240)) if isinstance(b, dict) else (None, "")
        if isinstance(k, int) and not isinstance(k, bool) and 1 <= k <= len(steps) and k not in seen and why:
            seen.add(k)
            because.append({"step": k, "why": why})
    first = [s for s in (_str(x, 200) for x in (got.get("first_steps") if isinstance(
        got.get("first_steps"), list) else [])) if s]
    if not first:
        return None
    used = got.get("cards") if isinstance(got.get("cards"), list) else []
    used = [cards[k - 1] for k in dict.fromkeys(k for k in used if isinstance(k, int) and not isinstance(k, bool))
            if 1 <= k <= len(cards)]
    h = got.get("hinge") if isinstance(got.get("hinge"), dict) else {}
    k, other, then = h.get("step"), _str(h.get("if"), 120).rstrip("."), _str(h.get("then"), 300)
    # the choice it turns on: a real step, and an answer that was not the one given
    hinge = ({"step": k, "if": other, "then": then}
             if isinstance(k, int) and not isinstance(k, bool) and 1 <= k <= len(steps) and other and then
             and other.lower() != str(steps[k - 1].get("answer", "")).lower().rstrip(".") else None)
    return {"title": _str(got.get("title"), 90) or "What to do", "recommendation": rec,
            "summary": _str(got.get("summary"), 500), "because": because[:4], "first_steps": first[:5],
            "ticked": [], "cards": [{"id": c["id"], "title": c["title"]} for c in used],
            "hinge": hinge, "risk": _str(got.get("risk"), 300), "care": _str(got.get("care"), 300)}


def keep_result(r: dict) -> Optional[dict]:
    """A recommendation as the page sends it back to be kept."""
    cards = [c for c in (r.get("cards") or []) if isinstance(c, dict) and c.get("id")]
    out = clean_result({**r, "cards": list(range(1, len(cards) + 1))}, [{}] * MAX_STEPS,
                       [{"id": _str(c["id"], 26), "title": _str(c.get("title"), 200) or "Untitled"} for c in cards])
    if out:
        out["ticked"] = sorted({k for k in (r.get("ticked") or [])
                                if isinstance(k, int) and 0 <= k < len(out["first_steps"])})
    return out


def finish(model, goal: str, steps: list[dict], cards: list[dict],
           stop: Optional[Callable[[], bool]] = None) -> dict:
    """The recommendation for the path. Called with the question slot held."""
    if len(steps) < 2:
        raise DecideError("answer two questions first")
    why = ""
    for _ in range(2):
        got, why = json_reply(model, END, _shown(goal, steps, cards), 900, END_SECONDS, stop=stop)
        result = clean_result(got, steps, cards)
        if result:
            return result
        if why in ("stopped", "took too long"):
            break
    raise _fail(why)


# ----------------------------------------------- two paths side by side --

def clean_compare(got) -> Optional[dict]:
    """What two paths share and where they differ; None when it says neither."""
    if not isinstance(got, dict):
        return None
    depends = re.sub(r"^it depends on\s+", "", _str(got.get("depends"), 120), flags=re.I).rstrip(".")
    differ = []
    for d in got.get("differ") if isinstance(got.get("differ"), list) else []:
        d = d if isinstance(d, dict) else {}
        what, a, b = _str(d.get("what"), 40), _str(d.get("a"), 140), _str(d.get("b"), 140)
        if what and a and b and a.lower() != b.lower() and what.lower() not in {x["what"].lower() for x in differ}:
            differ.append({"what": what, "a": a, "b": b})
    same = list(dict.fromkeys(s for s in (_str(x, 160) for x in (
        got.get("same") if isinstance(got.get("same"), list) else [])) if s))
    if not depends and not differ:
        return None
    return {"depends": depends, "differ": differ[:2], "same": same[:3]}


def clean_pair(steps: list[dict], body: dict) -> tuple[dict, dict]:
    """The two sides to compare: the answer each gave to the last of `steps`,
    the question where they part, and what each led to."""
    out = []
    for side in (body.get("a"), body.get("b")):
        side = side if isinstance(side, dict) else {}
        answer = _str(side.get("answer"), 300)
        result = keep_result(side["result"]) if isinstance(side.get("result"), dict) else None
        if not steps or not answer or result is None:
            raise DecideError("finish both paths first")
        out.append({"answer": answer, "result": result})
    return out[0], out[1]


def _said_result(name: str, answer: str, r: dict) -> str:
    return "\n".join([f"{name} (answered: {answer})", r["title"], r["recommendation"],
                      "First steps: " + "; ".join(r["first_steps"])])


def compare(model, goal: str, steps: list[dict], a: dict, b: dict,
            stop: Optional[Callable[[], bool]] = None) -> dict:
    """Two finished paths set side by side: `a` and `b` each have the answer
    given where they part, and the result. Called with the slot held."""
    shown = "\n\n".join([f"GOAL\n{goal}", f"THE QUESTION\n{steps[-1]['question']}",
                         _said_result("A", a["answer"], a["result"]), _said_result("B", b["answer"], b["result"])])
    why = ""
    for _ in range(2):
        got, why = json_reply(model, COMPARE, shown, 400, COMPARE_SECONDS, stop=stop)
        out = clean_compare(got)
        if out:
            return out
        if why in ("stopped", "took too long"):
            break
    raise _fail(why)
