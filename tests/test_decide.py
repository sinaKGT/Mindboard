"""Decision trees (DESIGN.md 96): what of the model's writing reaches the page,
trees kept half-way, and the routes."""

import json
import threading
import time

import pytest

from mindboard import decide
from mindboard.boards import create_board
from mindboard.bundle import create_backup, restore_backup
from mindboard.ids import ulid
from mindboard.paths import DataDir

from test_ask import TOKEN, client, cards, model  # noqa: F401  (fixtures)

H = {"X-Mindboard-Token": TOKEN}


class Says:
    """A model that says these replies in turn, and keeps what it was asked."""

    def __init__(self, *replies):
        self.replies, self.asked = list(replies), []

    def stream(self, messages, **kw):
        self.asked.append(messages[1]["content"])
        r = self.replies.pop(0)
        if isinstance(r, Exception):
            raise r
        yield {"type": "text", "text": r if isinstance(r, str) else json.dumps(r)}


def step(q="What stops you?", a="No time", **kw):
    return {"question": q, "answer": a, "options": ["No time", "Money"], **kw}


def q(question="What do you drink?", options=("Wine", "Beer", "Water"), **kw):
    return {"question": question, "options": list(options), **kw}


OK = {"bad": []}


def test_a_good_question_is_asked_once():
    m = Says(q(), OK)
    got = decide.next_question(m, "Lose weight", [step()], [])
    assert got == {"question": "What do you drink?", "options": ["Wine", "Beer", "Water"], "enough": False}
    assert "1. What stops you? -> No time" in m.asked[0]


def test_answers_that_are_no_answers_are_dropped():
    got = decide.clean_question(q(options=["Not sure", "Wine.", "wine", "Other", "Don't know", "I'm not sure",
                                           "", None, "None of these", "Beer", "Other people's cooking"]), [])
    assert got["options"][:2] == ["Wine", "Beer"]


def test_a_repeat_is_sent_back_with_what_was_wrong():
    m = Says(q("What stops you, now?"), q(), OK)
    got = decide.next_question(m, "g", [step("What stops you now?")], [])
    assert got["question"] == "What do you drink?"
    assert "YOUR LAST TRY" in m.asked[1] and "What stops you, now?" in m.asked[1]


def test_answers_that_do_not_reply_are_taken_out():
    m = Says(q(options=["Wine", "Beer", "Eat less", "Water"]), {"bad": [3]})
    assert decide.next_question(m, "g", [], [])["options"] == ["Wine", "Beer", "Water"]


def test_the_better_of_two_tries_is_kept():
    m = Says(q("First?", ["A1", "B1", "C1"]), {"bad": [3]}, q("Second?", ["A2", "B2", "C2"]), {"bad": [2, 3]})
    got = decide.next_question(m, "g", [], [])
    assert (got["question"], got["options"]) == ("First?", ["A1", "B1"])


def test_a_question_with_a_fault_in_its_logic_is_sent_back():
    m = Says(q("Why did your diet fail?"), {"fault": "no diet was mentioned", "bad": []}, q(), {"fault": "None.", "bad": []})
    got = decide.next_question(m, "Lose weight", [step()], [])
    assert got["question"] == "What do you drink?"
    assert "What stops you? -> No time" in m.asked[1], "the check reads the path too"
    assert "no diet was mentioned" in m.asked[2]


def test_of_two_overlapping_answers_the_later_goes():
    assert decide.read_check({"overlap": [[2, 1], [2, 3], [4, 4], "x", [1, 9]], "assumes": "nothing"}, 4) == ("", {2})
    assert decide.read_check({"overlap": [[1, 2]], "bad": [1]}, 3) == ("", {1}), "the pair is already apart"
    fault, _ = decide.read_check({"assumes": "they diet", "fault": "leading", "bad": "x"}, 3)
    assert "they diet" in fault and "leading" in fault


def test_a_sound_question_with_fewer_answers_beats_a_faulty_one():
    m = Says(q("Loaded?"), {"fault": "loaded", "bad": []}, q("Sound?"), {"fault": "", "bad": [1]})
    assert decide.next_question(m, "g", [], [])["question"] == "Sound?"


def test_a_check_that_fails_does_not_lose_the_question():
    m = Says(q(), RuntimeError("gone"))
    assert len(decide.next_question(m, "g", [], [])["options"]) == 3


@pytest.mark.parametrize("bad", ["no json", {"question": ""}, {"question": "Q?", "options": "text"},
                                 {"question": "Q?", "options": ["One"]}, {"options": ["a", "b"]}])
def test_nothing_usable_is_said_not_made_up(bad):
    with pytest.raises(decide.DecideError):
        decide.next_question(Says(bad, bad), "g", [], [])


def test_enough_waits_for_three_answers_and_comes_by_itself_at_five():
    def enough(n, said):
        steps = [step(f"Question number {i} about topic{i}?") for i in range(n)]
        return decide.next_question(Says(q(enough=said), OK), "g", steps, [])["enough"]
    assert not enough(2, True)
    assert enough(3, True) and not enough(4, False)
    assert enough(5, False)


def test_a_recommendation_names_only_steps_and_cards_that_exist():
    m = Says({"title": "T", "recommendation": "R", "first_steps": ["a", "", 3], "cards": [2, 9, 2, "1"],
              "because": [{"step": 2, "why": "w"}, {"step": 2, "why": "again"}, {"step": 0, "why": "x"},
                          {"step": 7, "why": "x"}, {"step": 1, "why": ""}, "junk"]})
    got = decide.finish(m, "g", [step(), step("Next?")], [{"id": "A", "title": "One", "text": ""},
                                                         {"id": "B", "title": "Two", "text": "t"}])
    assert got["because"] == [{"step": 2, "why": "w"}]
    assert got["cards"] == [{"id": "B", "title": "Two"}]
    assert got["first_steps"] == ["a", "3"]


@pytest.mark.parametrize("hinge, kept", [
    ({"step": 1, "if": "Money.", "then": "Save first."}, True),
    ({"step": 1, "if": "no time.", "then": "The same."}, False),     # the answer that was given
    ({"step": 3, "if": "Money", "then": "x"}, False), ({"step": True, "if": "Money", "then": "x"}, False),
    ({"step": 1, "if": "Money"}, False), ("step 1", False), (None, False)])
def test_what_it_turns_on_is_a_real_step_answered_otherwise(hinge, kept):
    m = Says({"recommendation": "R", "first_steps": ["a"], "hinge": hinge, "risk": "You stop early."})
    got = decide.finish(m, "g", [step(), step("Next?")], [])
    assert (got["hinge"] == {"step": 1, "if": "Money", "then": "Save first."}) if kept else got["hinge"] is None
    assert decide.keep_result(got) == got, "kept as it is"


def test_too_many_steps_and_empty_ones_are_refused():
    with pytest.raises(decide.DecideError):
        decide.clean_steps([step()] * (decide.MAX_STEPS + 1))
    with pytest.raises(decide.DecideError):
        decide.clean_steps([{"question": "Q?"}])
    with pytest.raises(decide.DecideError):
        decide.finish(Says(), "g", [step()], [])


# ------------------------------------------------------------ kept trees --

def test_a_tree_is_kept_and_carried_on(dd, board):
    tid = ulid()
    decide.put(dd, board["id"], tid, {"goal": "Lose  weight", "steps": [step(dx=12.6, own=True)], "next": q()})
    decide.put(dd, board["id"], tid, {"goal": "Lose weight", "steps": [step(dx=5), step("Two?")], "next": None})
    got = decide.listing(dd)
    assert len(got) == 1 and len(got[0]["steps"]) == 2 and got[0]["steps"][0]["dx"] == 5
    other = create_board(dd, "Other", "")
    with pytest.raises(decide.DecideError):
        decide.put(dd, other["id"], tid, {"goal": "x", "steps": []})
    assert not decide.delete(dd, other["id"], tid)
    decide.drop_board(dd, board["id"])
    assert decide.load(dd) == []


def test_an_older_copy_does_not_undo_a_newer_one(dd, board):
    tid, bid = ulid(), board["id"]
    first = decide.put(dd, bid, tid, {"goal": "g", "steps": [step()]})
    second = decide.put(dd, bid, tid, {"goal": "g", "steps": [step(), step("Two?")], "updated": first["updated"]})
    assert second["updated"] != first["updated"]
    with pytest.raises(decide.Changed):
        decide.put(dd, bid, tid, {"goal": "g", "steps": [], "updated": first["updated"]})
    assert len(decide.load(dd)[0]["steps"]) == 2
    decide.delete(dd, bid, tid)
    with pytest.raises(decide.Changed):              # deleted there: it does not come back
        decide.put(dd, bid, tid, {"goal": "g", "steps": [], "updated": second["updated"]})


def test_a_damaged_file_is_kept_aside(dd, board):
    decide._path(dd).write_text("{half", encoding="utf-8")
    decide.put(dd, board["id"], ulid(), {"goal": "g", "steps": []})
    assert len(decide.load(dd)) == 1
    assert [p.read_text() for p in dd.root.glob("decisions.damaged-*.json")] == ["{half"]


def test_trees_travel_in_a_backup(dd, board, tmp_path):
    result = {"title": "T", "recommendation": "R", "first_steps": ["a", "b"], "ticked": [1, 9],
              "because": [{"step": 1, "why": "w"}], "cards": [{"id": "C" * 26, "title": "Card"}]}
    tid = ulid()
    decide.put(dd, board["id"], tid, {"goal": "g", "steps": [step(), step("Two?")], "result": result})
    out = tmp_path / "b.zip"
    create_backup(dd, out)
    fresh = DataDir(tmp_path / "fresh").ensure()
    restore_backup(fresh, out)
    kept = decide.listing(fresh)[0]
    # restoring over the board keeps a tree made since, and drops one that is not a tree
    later = ulid()
    decide.put(dd, board["id"], later, {"goal": "later", "steps": []})
    restore_backup(dd, out, mode="replace")
    assert {t["id"] for t in decide.load(dd)} == {tid, later}
    assert decide.restore(dd, [{"id": ulid(), "board": board["id"]}, "x"], replace=True) == 0
    assert kept["result"]["ticked"] == [1] and kept["result"]["cards"][0]["id"] == "C" * 26


# ------------------------------------------------- What if: a second path --

RESULT = {"title": "T", "recommendation": "R", "first_steps": ["a"]}


def two(at=1, **kw):
    """A tree with two paths that part at its second question."""
    return {"goal": "Buy a car", "steps": [step(), step("How long?", "Until it dies"), step("Who?", "Me")],
            "result": RESULT, "other": {"at": at, "left": True, "result": RESULT, "steps": [
                step("Changed?", "By the page"), step("How long?", "Two years"), step("Sell?", "Fast")], **kw}}


def test_a_second_path_is_kept_beside_the_first(dd, board):
    tid = ulid()
    decide.put(dd, board["id"], tid, {**two(), "chosen": True, "compare": {"depends": "how long you keep it"}})
    got = decide.listing(dd)[0]
    assert [s["answer"] for s in got["other"]["steps"]] == ["No time", "Two years", "Fast"], "what they share is one"
    assert got["other"]["left"] and got["chosen"] and got["compare"]["depends"] == "how long you keep it"
    assert got["board_title"] == board["title"] and got["saved"] is False
    # unfinished: nothing to compare or choose yet
    half = decide.clean_tree(board["id"], tid, {**two(result=None), "chosen": True, "compare": {"depends": "x"}})
    assert half["other"] and half["compare"] is None and half["chosen"] is False


@pytest.mark.parametrize("other", [two(at=0)["other"], two(at=3)["other"], two(at=True)["other"], two(at=-1)["other"],
                                   "x", None, two(steps=[])["other"]])
def test_a_second_path_that_parts_nowhere_is_dropped(board, other):
    data = {**two(), "other": other}
    if isinstance(other, dict) and other["at"] == 0:
        other["steps"][0]["answer"] = "No time"          # the same answer: not another path
    assert decide.clean_tree(board["id"], ulid(), data)["other"] is None


def test_a_comparison_says_only_what_differs():
    got = decide.clean_compare({"depends": "It depends on you.", "differ": [
        {"what": "Price", "a": "Low", "b": "low"}, {"what": "Look for", "a": "x", "b": "y"}, {"what": "look for", "a": "1", "b": "2"}, "z"], "same": ["s", None, "s"]})
    assert got == {"depends": "you", "differ": [{"what": "Look for", "a": "x", "b": "y"}], "same": ["s"]}
    assert decide.clean_compare({"same": ["s"]}) is None and decide.clean_compare([]) is None


def test_the_model_is_shown_both_paths():
    m = Says("nonsense", {"depends": "time"})
    a, b = {"answer": "Long", "result": RESULT}, {"answer": "Short", "result": {**RESULT, "title": "U"}}
    assert decide.compare(m, "g", [step("How long?")], a, b)["depends"] == "time"
    assert "A (answered: Long)\nT" in m.asked[0] and "B (answered: Short)\nU" in m.asked[0]


# ---------------------------------------------------------------- routes --

def test_the_whole_way_through(client, board, cards):  # noqa: F811
    url = f"/api/boards/{board['id']}/decisions"
    steps = []
    for i in range(3):
        got = client.post(f"{url}/next", headers=H, json={"goal": "Where to mount it", "steps": steps})
        assert got.status_code == 200, got.text
        got = got.json()
        assert got["options"] == ["Cost", "Time", "People"], "no 'Not sure', and the bad fit taken out"
        steps.append({"question": got["question"], "options": got["options"], "answer": "Cost"})
    end = client.post(f"{url}/finish", headers=H, json={"goal": "Where to mount it", "steps": steps}).json()
    assert [b["step"] for b in end["because"]] == [1]
    assert len(end["cards"]) == 1 and end["cards"][0]["id"] in cards.values()
    tid = ulid()
    assert client.put(f"{url}/{tid}", headers=H, json={"goal": "g", "steps": steps, "result": end}).status_code == 200
    assert client.get("/api/decisions", headers=H).json()["trees"][0]["result"]["title"] == "Start small"
    assert client.delete(f"{url}/{tid}", headers=H).json() == {"deleted": True}


def test_two_paths_are_compared(client, board, cards):  # noqa: F811
    url = f"/api/boards/{board['id']}/decisions/compare"
    a, b = {"answer": "Long", "result": RESULT}, {"answer": "Short", "result": RESULT}
    got = client.post(url, headers=H, json={"goal": "g", "steps": [step()], "a": a, "b": b})
    assert got.status_code == 200, got.text
    assert got.json() == {"depends": "how long you keep it", "same": ["Set a top price"],
                          "differ": [{"what": "Look for", "a": "History", "b": "Demand"}]}
    for bad in ({"a": a}, {"a": a, "b": {"answer": "Short"}}, {"a": a, "b": b, "steps": []}):
        assert client.post(url, headers=H, json={"goal": "g", "steps": [step()], **bad}).status_code == 400


def test_a_saved_tree_is_not_saved_once_its_group_is_undone(client, board, cards):  # noqa: F811
    tid, group = ulid(), next(iter(cards.values()))
    client.put(f"/api/boards/{board['id']}/decisions/{tid}", headers=H, json={"goal": "g", "steps": [], "group": group})
    saved = lambda: client.get("/api/decisions", headers=H).json()["trees"][0]["saved"]  # noqa: E731
    assert saved() is True
    client.post(f"/api/boards/{board['id']}/ops", headers=H, json={"envelopes": [
        {"opId": ulid(), "op": {"kind": "node.delete", "ids": [group]}}]})
    assert saved() is False


def test_bad_requests_are_said(client, board):  # noqa: F811
    url = f"/api/boards/{board['id']}/decisions"
    assert client.post(f"{url}/next", headers=H, json={"goal": " "}).status_code == 400
    assert client.post(f"{url}/finish", headers=H, json={"goal": "g", "steps": [step()]}).status_code == 502
    assert client.post(f"{url}/dance", headers=H, json={"goal": "g"}).status_code == 404
    assert client.put(f"{url}/short", headers=H, json={"goal": "g"}).status_code == 400
    assert client.post(f"/api/boards/{'0' * 26}/decisions/next", headers=H, json={"goal": "g"}).status_code == 404


def test_it_works_after_the_chat_has_answered(client, board, cards):  # noqa: F811
    """The chat leaves the model told to stop; a tree's question is not stopped by it."""
    url = f"/api/boards/{board['id']}"
    assert client.post(f"{url}/ask", headers=H, json={"question": "where?", "cards": []}).status_code == 200
    got = client.post(f"{url}/decisions/next", headers=H, json={"goal": "g", "steps": []})
    assert got.status_code == 200, got.text


def test_a_run_is_stopped_by_name(client, board, cards):  # noqa: F811
    url = f"/api/boards/{board['id']}/decisions"
    client.post(f"{url}/next", headers=H, json={"goal": "warm up"})          # the model is loaded
    threading.Timer(0.5, lambda: client.post(f"{url}/stop", headers=H, json={"run": "r1"})).start()
    t = time.time()
    got = client.post(f"{url}/next", headers=H, json={"goal": "Think SLOWLY", "run": "r1"})
    assert (got.status_code, got.json()["detail"]) == (502, "stopped") and time.time() - t < 4
    assert client.post(f"{url}/next", headers=H, json={"goal": "g"}).status_code == 200, "the model is free again"


def test_only_rejected_answers_leaves_the_question_to_type(dd, board):
    m = Says(q(), {"bad": [1, 2, 3]}, q("Other?"), {"bad": [1, 2]})
    assert decide.next_question(m, "g", [], [])["options"] == ["Water"]


def test_a_page_that_has_gone_stops_the_model():
    gone = threading.Event()

    class Endless:
        closed = False

        def stream(self, messages, **kw):
            try:
                while True:
                    time.sleep(0.01)
                    yield {"type": "text", "text": "x"}
            finally:
                self.closed = True

    m = Endless()
    threading.Timer(0.1, gone.set).start()
    t = time.time()
    with pytest.raises(decide.DecideError):
        decide.next_question(m, "g", [], [], stop=gone.is_set)
    assert time.time() - t < 2 and m.closed
