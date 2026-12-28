"""FastAPI application. Binds 127.0.0.1 only; localhost is not a trust boundary,
so every /api route requires the per-install token (see DESIGN.md 6)."""

import json
import queue
import re
import threading
import shutil
import tempfile
from pathlib import Path
from typing import Any, Optional

import numpy as np
from fastapi import FastAPI, File, Form, HTTPException, Request, UploadFile, WebSocket
from fastapi.responses import FileResponse, JSONResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles
from starlette.background import BackgroundTask

from . import __version__, runtime
from .assets import (
    NotOpenable, copy_asset, fetch_bytes, fetch_url, link_asset, parse_range, resolve,
    store_bytes, store_stream, stream_file, thumbnail, working_copy,
)
from .boards import board_meta, conn_for, create_board, delete_board, list_boards
from .bundle import (
    BundleError, backup_filename, check_files, create_backup, export_board, import_bundle, is_backup,
    restore_backup,
)
from .ids import ulid
from .models import (AskRequest, BoardCreate, CheckRequest, BoardPatch, DraftRequest, ExpertBody,
                     GuideRequest, OpsRequest, SpeakRequest)
from .ops import apply_envelopes, read_graph
from .paths import DataDir

WEB_DIR = Path(__file__).parent / "web"
SAFE_NAME = re.compile(r"[^A-Za-z0-9._-]+")


SHORT_WAIT = 30.0   # fixing a card's writing or drafting one waits this long for the model


def take_turn(model, timeout: Optional[float] = None) -> bool:
    """The model's one question slot, waited for (DESIGN.md 60): a picture
    being described in the background finishes and steps aside, so a question
    is not told "still answering" just because the model was busy a moment."""
    take = getattr(model, "take_turn", None)
    if take is None:                       # a stand-in model in the tests
        return model._asking.acquire(timeout=timeout if timeout is not None else 10)
    return take(timeout) if timeout is not None else take()


def create_app(dd: DataDir, token: str, dev: bool = False) -> FastAPI:
    app = FastAPI(title="Mindboard", version=__version__, docs_url=None, redoc_url=None)
    app.state.dd = dd
    app.state.token = token

    # ---------------------------------------------------------------- auth --
    @app.middleware("http")
    async def token_gate(request: Request, call_next):
        path = request.url.path
        supplied = (
            request.query_params.get("t")
            or request.headers.get("x-mindboard-token")
            or request.cookies.get("mb_token")
        )
        if path.startswith("/api/") and supplied != token:
            return JSONResponse({"detail": "unauthorized"}, status_code=401)
        response = await call_next(request)
        if request.query_params.get("t") == token:
            response.set_cookie(
                "mb_token", token, httponly=True, samesite="strict", max_age=60 * 60 * 24 * 365
            )
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["Referrer-Policy"] = "no-referrer"
        return response

    def board_or_404(bid: str) -> dict[str, Any]:
        meta = board_meta(dd, bid)
        if meta is None:
            raise HTTPException(404, "no such board")
        return meta

    # -------------------------------------------------------------- boards --
    @app.get("/healthz")
    def healthz():
        return {"ok": True, "version": __version__, "data_dir": str(dd.root)}

    @app.get("/api/boards")
    def api_list_boards():
        return {"boards": list_boards(dd)}

    @app.post("/api/boards")
    def api_create_board(body: BoardCreate):
        return create_board(dd, body.title, body.description)

    @app.get("/api/boards/{bid}")
    def api_get_board(bid: str):
        return board_or_404(bid)

    @app.patch("/api/boards/{bid}")
    def api_patch_board(bid: str, body: BoardPatch):
        board_or_404(bid)
        patch = {k: v for k, v in body.model_dump().items() if v is not None}
        if patch:
            apply_envelopes(conn_for(dd, bid), bid,
                            [{"opId": ulid(), "op": {"kind": "board.update", "patch": patch}}])
        return board_or_404(bid)

    @app.delete("/api/boards/{bid}")
    def api_delete_board(bid: str):
        board_or_404(bid)
        from .decide import drop_board       # its decision trees go with it (DESIGN.md 96)

        drop_board(dd, bid)
        return {"deleted": delete_board(dd, bid)}

    # --------------------------------------------------------------- graph --
    @app.get("/api/boards/{bid}/graph")
    def api_graph(bid: str):
        meta = board_or_404(bid)
        graph = read_graph(conn_for(dd, bid), bid)
        indexer.want(bid)              # opened: get its search index ready meanwhile
        return {"board": meta, "revision": meta["revision"], **graph}

    @app.post("/api/boards/{bid}/ops")
    def api_ops(bid: str, body: OpsRequest):
        board_or_404(bid)
        try:
            result = apply_envelopes(conn_for(dd, bid), bid, body.envelopes)
        except Exception as exc:
            raise HTTPException(400, str(exc))
        indexer.want(bid)              # changed: its new cards get their vectors
        return result

    @app.get("/api/boards/{bid}/search")
    def api_search(bid: str, q: str = "", limit: int = 30):
        board_or_404(bid)
        q = q.strip()
        if not q:
            return {"results": []}
        c = conn_for(dd, bid)
        term = " ".join(f'"{w}"*' for w in re.findall(r"\w+", q))
        if not term:
            return {"results": []}
        try:
            rows = c.execute(
                """SELECT f.node_id, n.type, n.title, n.parent_id,
                          snippet(node_fts, 2, '', '', '...', 12) AS snip
                   FROM node_fts f JOIN node n ON n.id = f.node_id
                   WHERE node_fts MATCH ? LIMIT ?""", (term, limit)).fetchall()
        except Exception:
            return {"results": []}
        return {"results": [
            {"id": r["node_id"], "type": r["type"], "title": r["title"],
             "parent": r["parent_id"], "snippet": r["snip"]} for r in rows]}

    # -------------------------------------------------------------- assets --
    @app.post("/api/boards/{bid}/assets")
    def api_upload_asset(
        bid: str,
        file: UploadFile = File(...),
        node_id: Optional[str] = Form(None),
        role: str = Form("primary"),
        width: Optional[int] = Form(None),
        height: Optional[int] = Form(None),
        duration_ms: Optional[int] = Form(None),
    ):
        """Take a copy of the file. The board owns it from here on.

        Streamed rather than read whole: an hour of screen recording is several
        gigabytes, and this endpoint should not need that much memory to accept
        one. A plain `def` on purpose - it runs on a worker thread, so a long
        upload does not stall the rest of the app.
        """
        board_or_404(bid)
        c = conn_for(dd, bid)
        try:
            info = store_stream(
                dd, c, bid, file.file,
                declared_mime=file.content_type or "",
                orig_name=file.filename or "",
                width=width, height=height, duration_ms=duration_ms,
            )
        except ValueError as exc:
            raise HTTPException(400, str(exc))
        if node_id:
            link_asset(c, node_id, info["sha256"], role)
        return info

    @app.post("/api/boards/{bid}/assets/copy")
    def api_copy_asset(bid: str, payload: dict):
        """Copy one file from another board - what a node pasted across boards needs."""
        board_or_404(bid)
        src = (payload or {}).get("from_board", "")
        sha = (payload or {}).get("sha256", "")
        board_or_404(src)
        info = copy_asset(dd, src, conn_for(dd, src), bid, conn_for(dd, bid), sha)
        if info is None:
            raise HTTPException(404, "no such asset")
        return info

    @app.post("/api/boards/{bid}/assets/from-url")
    def api_asset_from_url(bid: str, payload: dict):
        board_or_404(bid)
        url = (payload or {}).get("url", "").strip()
        if not url.startswith(("http://", "https://")):
            raise HTTPException(400, "expected an http(s) URL")
        try:
            got = fetch_url(url)
        except Exception as exc:
            raise HTTPException(400, f"could not fetch that URL: {exc}")
        if got["kind"] == "link":
            # Store the preview picture locally, like any other media. A board
            # should still show what a link is when the network is not there.
            conn = conn_for(dd, bid)
            candidates = list((got.get("video") or {}).get("thumb_urls") or [])
            if got.get("image"):
                candidates.append(got["image"])
            thumb = None
            for candidate in candidates:
                fetched = fetch_bytes(candidate)
                if fetched is None:
                    continue
                payload, ctype = fetched
                try:
                    info = store_bytes(dd, conn, bid, payload, declared_mime=ctype,
                                       orig_name="preview", source_url=candidate)
                except Exception:
                    continue
                if info["mime"].startswith("image/") and info["bytes"] > 1024:
                    thumb = info["sha256"]
                    break
            return {**got, "thumb": thumb}
        info = store_bytes(
            dd, conn_for(dd, bid), bid, got["data"],
            declared_mime=got["mime"], orig_name=got["orig_name"], source_url=url,
        )
        return {"kind": "media", **info, "source_url": url}

    @app.get("/api/boards/{bid}/assets/{sha}")
    def api_get_asset(bid: str, sha: str, request: Request):
        board_or_404(bid)
        c = conn_for(dd, bid)
        path = resolve(dd, c, bid, sha)
        if path is None:
            raise HTTPException(404, "no such asset")
        row = c.execute("SELECT mime, orig_name FROM asset WHERE sha256=?", (sha,)).fetchone()
        mime = row["mime"]
        size = path.stat().st_size
        inline = mime.startswith(("image/", "video/", "audio/")) or mime == "application/pdf"
        name = SAFE_NAME.sub("_", row["orig_name"] or f"{sha[:12]}")
        base = {
            "Accept-Ranges": "bytes",
            "Cache-Control": "private, max-age=31536000, immutable",
            "Content-Disposition": f'{"inline" if inline else "attachment"}; filename="{name}"',
            "X-Content-Type-Options": "nosniff",
        }
        rng = parse_range(request.headers.get("range", ""), size)
        if rng is None:
            return FileResponse(path, media_type=mime, headers=base)
        start, end = rng
        headers = {**base, "Content-Range": f"bytes {start}-{end}/{size}",
                   "Content-Length": str(end - start + 1)}
        return StreamingResponse(stream_file(path, start, end), status_code=206,
                                 media_type=mime, headers=headers)

    @app.post("/api/boards/{bid}/assets/{sha}/open")
    def api_open_asset(bid: str, sha: str):
        """Open one of the board's files in this computer's own app for it - a
        PDF in your PDF reader.

        A browser cannot start an app; this server can, because it runs on the
        same machine as the person using it. What it opens is a read-only copy
        under the file's real name (assets.working_copy), found by hash in this
        board's own records - never a path from the request. Not an op: opening
        a file changes nothing on the board.
        """
        board_or_404(bid)
        try:
            path = working_copy(dd, conn_for(dd, bid), bid, sha)
        except FileNotFoundError:
            raise HTTPException(404, "no such file on this board")
        except NotOpenable as exc:
            raise HTTPException(415, str(exc))
        try:
            runtime.open_file(path)
        except OSError:
            raise HTTPException(
                409, f"no app on this computer opens {path.suffix.lstrip('.').upper()} files")
        return {"opened": path.name}

    @app.get("/api/boards/{bid}/assets/{sha}/thumb")
    def api_get_thumb(bid: str, sha: str, size: int = 480):
        board_or_404(bid)
        p = thumbnail(dd, conn_for(dd, bid), bid, sha, size)
        if p is None:
            raise HTTPException(404, "no thumbnail")
        return FileResponse(p, media_type="image/webp",
                            headers={"Cache-Control": "private, max-age=31536000, immutable"})

    # ----------------------------------------------------------------- ask --
    held: dict[str, Any] = {}
    app.state.ask = held

    def stop_model() -> None:
        indexer.stop()
        for key in ("model", "embed", "rerank"):
            if held.get(key) is not None:
                held[key].stop()

    app.router.on_shutdown.append(stop_model)

    def local_model():
        """One model for the whole app, made on first use. None until set up."""
        from . import llm

        inst = llm.find_install()
        if inst is None:
            return None
        current = held.get("model")
        if current is None or current.inst.model != inst.model:
            if current is not None:
                current.stop()
            current = held["model"] = llm.LocalModel(inst)
        return current

    def search_model(key: str):
        """A search model - "embed" for finding cards by meaning, "rerank" for
        reading candidates closely - made on first use. None when it is not
        installed: search then goes without it. Where each runs is settled
        between the models themselves (llm.make_room)."""
        from . import llm

        inst = llm.find_install()
        path = None if inst is None else inst.embedder if key == "embed" else inst.reranker
        if path is None:
            return None
        current = held.get(key)
        if current is None or (
                (current.inst.embedder if key == "embed" else current.inst.reranker) != path):
            if current is not None:
                current.stop()
            kind = llm.EmbedModel if key == "embed" else llm.RerankModel
            current = held[key] = kind(inst)
        return current

    # Cards are embedded in the background - when a board is opened and after
    # each change - so a question never waits for it (indexer.py)
    from .indexer import Indexer

    # it describes pictures with the chat model - loading it for a picture
    # never described (DESIGN.md 51), so a new picture is soon found by what it shows
    indexer = Indexer(dd, lambda: search_model("embed"), describer=local_model)
    app.state.indexer = indexer

    @app.post("/api/boards/{bid}/proofread")
    def api_proofread(bid: str, body: dict):
        """A card's title and text with spelling and grammar fixed (DESIGN.md
        56). Writes nothing: the interface changes the card, undoably."""
        from .ask import proofread

        board_or_404(bid)
        model = local_model()
        if model is None:
            raise HTTPException(503, "Set up the AI first - choose 6 in the Mindboard menu")
        if not take_turn(model, SHORT_WAIT):
            raise HTTPException(409, "still answering the last question - try again in a moment")
        try:
            return proofread(model, str(body.get("title") or "")[:300], str(body.get("text") or "")[:20000])
        finally:
            model._asking.release()

    @app.post("/api/boards/{bid}/beautify")
    def api_beautify(bid: str, body: dict):
        """A card's text laid out as Markdown, the same words (DESIGN.md 78).
        Writes nothing: the interface shows it, and changes the card only if
        the person applies it, undoably."""
        from .ask import beautify

        board_or_404(bid)
        model = local_model()
        if model is None:
            raise HTTPException(503, "Set up the AI first - choose 6 in the Mindboard menu")
        if not take_turn(model, SHORT_WAIT):
            raise HTTPException(409, "still answering the last question - try again in a moment")
        try:
            return beautify(model, str(body.get("title") or "")[:300], str(body.get("text") or "")[:20000],
                            colour=str(body.get("colour") or "")[:20] or None)
        finally:
            model._asking.release()

    @app.post("/api/boards/{bid}/table")
    def api_answer_table(bid: str, body: dict):
        """An answer's own words laid out as a table (DESIGN.md 85). Reads
        only the answer it is sent - no search, no cards - and writes
        nothing: the page shows the table in place of the answer."""
        from .ask import answer_table

        board_or_404(bid)
        model = local_model()
        if model is None:
            raise HTTPException(503, "Set up the AI first - choose 6 in the Mindboard menu")
        if not take_turn(model, SHORT_WAIT):
            raise HTTPException(409, "still answering the last question - try again in a moment")
        try:
            return answer_table(model, str(body.get("answer") or "")[:20000])
        finally:
            model._asking.release()

    @app.post("/api/boards/{bid}/summary")
    def api_answer_summary(bid: str, body: dict):
        """An answer's own words summarised (DESIGN.md 87). Reads only the
        answer it is sent and writes nothing: the page shows the summary in
        place of the answer."""
        from .ask import answer_summary

        board_or_404(bid)
        model = local_model()
        if model is None:
            raise HTTPException(503, "Set up the AI first - choose 6 in the Mindboard menu")
        if not take_turn(model, SHORT_WAIT):
            raise HTTPException(409, "still answering the last question - try again in a moment")
        try:
            return answer_summary(model, str(body.get("answer") or "")[:20000])
        finally:
            model._asking.release()

    @app.post("/api/boards/{bid}/cards/{nid}/break")
    def api_break_card(bid: str, nid: str):
        """Smaller cards drafted from one card's own words (DESIGN.md 72).
        Writes nothing: the interface adds the ones the person keeps."""
        from .ask import break_card

        board_or_404(bid)
        node = {n["id"]: n for n in read_graph(conn_for(dd, bid), bid)["nodes"]}.get(nid)
        if node is None:
            raise HTTPException(404, "that card is not on this board any more")
        model = local_model()
        if model is None:
            raise HTTPException(503, "Set up the AI first - choose 6 in the Mindboard menu")
        if not take_turn(model, SHORT_WAIT):
            raise HTTPException(409, "still answering the last question - try again in a moment")
        try:
            c = node.get("content") or {}
            return break_card(model, node.get("title") or "", str(c.get("text") or c.get("summary") or ""))
        finally:
            model._asking.release()

    @app.post("/api/boards/{bid}/cards/merge")
    def api_merge_cards(bid: str, body: dict):
        """One card drafted from several cards' own words (DESIGN.md 72).
        Writes nothing: the interface replaces the cards only if the person
        accepts, in one undoable step."""
        from .ask import MERGE_MAX, merge_cards

        board_or_404(bid)
        ids = [str(i) for i in (body.get("ids") or [])][:MERGE_MAX]
        nodes = {n["id"]: n for n in read_graph(conn_for(dd, bid), bid)["nodes"]}
        picked = [nodes[i] for i in ids if i in nodes]
        if len(picked) < 2:
            raise HTTPException(400, "choose two or more cards to merge")
        model = local_model()
        if model is None:
            raise HTTPException(503, "Set up the AI first - choose 6 in the Mindboard menu")
        if not take_turn(model, SHORT_WAIT):
            raise HTTPException(409, "still answering the last question - try again in a moment")
        try:
            return merge_cards(model, [{"title": n.get("title") or "",
                                        "text": str((n.get("content") or {}).get("text") or "")} for n in picked])
        finally:
            model._asking.release()

    @app.post("/api/boards/{bid}/cards/quiz")
    def api_quiz_question(bid: str, body: dict):
        """One quiz question about these cards, as data (DESIGN.md 77): the
        page shows the choices and marks the answer. Writes nothing."""
        from .ask import MERGE_MAX, quiz_question

        board_or_404(bid)
        ids = [str(i) for i in (body.get("ids") or [])][:MERGE_MAX]
        asked = [str(q)[:300] for q in (body.get("asked") or [])][:10]
        nodes = {n["id"]: n for n in read_graph(conn_for(dd, bid), bid)["nodes"]}
        picked = [nodes[i] for i in ids if i in nodes]
        if not picked:
            raise HTTPException(400, "choose a card to be quizzed on")
        model = local_model()
        if model is None:
            raise HTTPException(503, "Set up the AI first - choose 6 in the Mindboard menu")
        if not take_turn(model, SHORT_WAIT):
            raise HTTPException(409, "still answering the last question - try again in a moment")
        try:
            return quiz_question(model, [{"title": n.get("title") or "",
                                          "text": str((n.get("content") or {}).get("text") or "")}
                                         for n in picked], asked)
        finally:
            model._asking.release()

    @app.get("/api/boards/{bid}/cards/{nid}/related")
    def api_related_cards(bid: str, nid: str):
        """Cards that belong with this one, by the board's search on its words
        (DESIGN.md 72). Uses the search models only - not the question slot."""
        from .ask import AskError, related_cards

        board_or_404(bid)
        emb = search_model("embed")
        try:
            got = related_cards(dd, conn_for(dd, bid), bid, nid, emb,
                                emb.inst.embedder.name if emb else "", search_model("rerank"))
        except AskError as exc:
            raise HTTPException(404, str(exc))
        finally:
            indexer.want(bid)
        return {"results": got}

    # ---------------------------------------------- decision trees (DESIGN.md 96) --
    @app.get("/api/decisions")
    def api_decisions():
        from . import decide

        return {"trees": decide.listing(dd)}

    @app.put("/api/boards/{bid}/decisions/{tid}")
    def api_keep_decision(bid: str, tid: str, body: dict):
        from . import decide

        board_or_404(bid)
        try:
            return decide.put(dd, bid, tid, body)
        except decide.Changed as exc:
            raise HTTPException(409, str(exc))
        except decide.DecideError as exc:
            raise HTTPException(400, str(exc))

    @app.delete("/api/boards/{bid}/decisions/{tid}")
    def api_drop_decision(bid: str, tid: str):
        from . import decide

        board_or_404(bid)
        return {"deleted": decide.delete(dd, bid, tid)}

    # a question being made can be stopped by the page that asked for it, by its
    # run's name: a hang-up alone does not reach a route behind the token gate
    runs: dict[str, threading.Event] = {}
    runs_lock = threading.Lock()

    def run_named(name: str) -> threading.Event:
        with runs_lock:
            while len(runs) > 50:            # stops that came after their run had ended
                runs.pop(next(iter(runs)))
            return runs.setdefault(name, threading.Event())

    @app.post("/api/boards/{bid}/decisions/{what}")
    def api_decide(bid: str, what: str, body: dict):
        """The next question of a tree ("next"), its recommendation ("finish")
        or two finished paths side by side ("compare"), from what the page
        sends - or "stop", for the run it names. Writes nothing."""
        from . import decide

        board_or_404(bid)
        run = str(body.get("run") or ulid())[:40]
        if what == "stop":
            run_named(run).set()
            return {"stopped": True}
        if what not in ("next", "finish", "compare"):
            raise HTTPException(404, "no such step")
        try:
            goal, steps = decide.clean_goal(body.get("goal")), decide.clean_steps(body.get("steps"))
            pair = decide.clean_pair(steps, body) if what == "compare" else None
        except decide.DecideError as exc:
            raise HTTPException(400, str(exc))
        model = local_model()
        if model is None:
            raise HTTPException(503, "Ask your board is not set up yet - choose 6 in the "
                                     "Mindboard menu, or run: mindboard ai install")
        gone = run_named(run)
        held = False
        try:
            cards = []
            if pair is None:
                emb = search_model("embed")
                try:
                    cards = decide.own_cards(dd, conn_for(dd, bid), bid, goal, steps, emb,
                                             emb.inst.embedder.name if emb else "", search_model("rerank"))
                finally:
                    indexer.want(bid)
            held = take_turn(model, SHORT_WAIT)
            if not held:
                raise HTTPException(409, "still answering the last question - try again in a moment")
            step = decide.next_question if what == "next" else decide.finish
            for last in (False, True):
                model._cancel.clear()        # left set by the chat's last answer
                try:
                    if pair is not None:
                        return decide.compare(model, goal, steps, *pair, stop=gone.is_set)
                    return step(model, goal, steps, cards, stop=gone.is_set)
                except decide.Stopped as exc:
                    # a chat just closing can stop the model too: that was not for us
                    if gone.is_set() or last:
                        raise HTTPException(502, str(exc))
                except decide.DecideError as exc:
                    raise HTTPException(502, str(exc))
        finally:
            if held:
                model._asking.release()
            with runs_lock:
                runs.pop(run, None)

    @app.post("/api/boards/{bid}/ask/draft")
    def api_ask_draft(bid: str, body: DraftRequest):
        """A card drafted from an answer, for the person to check. Writes
        nothing: the card is added by the interface, through the op-log,
        only when the person presses Add."""
        from .ask import draft_card

        board_or_404(bid)
        model = local_model()
        if model is None:
            raise HTTPException(503, "Ask your board is not set up yet")
        if not take_turn(model, SHORT_WAIT):
            raise HTTPException(409, "still answering the last question - try again in a moment")
        try:
            nodes = {n["id"]: n for n in read_graph(conn_for(dd, bid), bid)["nodes"]}
            return draft_card(model, nodes, body.question, body.answer, body.cited,
                              body.candidates, [t.model_dump() for t in body.history])
        finally:
            model._asking.release()

    @app.post("/api/boards/{bid}/ask")
    async def api_ask(bid: str, body: AskRequest, request: Request):
        """Ask the local model about exactly these cards. Streams server-sent
        events: context, thinking, text..., then done with the checked answer.
        Reads the board only - nothing is written."""
        from starlette.concurrency import run_in_threadpool

        from .ask import AskError, answer_events, build, check_fits, own_context, take_pasted

        history = [t.model_dump() for t in body.history]

        def prepare():
            board_or_404(bid)
            model = local_model()
            if model is None:
                raise HTTPException(503, "Ask your board is not set up yet - choose 6 in the "
                                         "Mindboard menu, or run: mindboard ai install")
            if body.own:
                # Board off (DESIGN.md 63): nothing from the board, so nothing
                # to search by - a pasted picture goes straight to the model
                try:
                    return model, own_context(take_pasted(body.images)), model.memory_note()
                except AskError as exc:
                    raise HTTPException(400, str(exc))
            if body.images:
                # pasted pictures (DESIGN.md 62): read now, so a bad one is
                # refused at once; looked at and searched by once the model is held
                try:
                    return model, take_pasted(body.images), model.memory_note()
                except AskError as exc:
                    raise HTTPException(400, str(exc))
            try:
                emb = search_model("embed")
                ctx = build(dd, conn_for(dd, bid), bid, body.cards, body.question, history,
                            emb, emb.inst.embedder.name if emb else "", search_model("rerank"),
                            background=True, keep=body.keep, explain=body.explain)
            except AskError as exc:
                raise HTTPException(400, str(exc))
            finally:
                indexer.want(bid)      # whatever the question did not embed, the indexer will
            try:
                check_fits(ctx, body.question, history, body.think)
            except AskError as exc:
                raise HTTPException(413, str(exc))
            return model, ctx, model.memory_note()

        model, ctx, warning = await run_in_threadpool(prepare)
        if isinstance(ctx, list):
            pics = ctx

            def with_pictures():
                question = yield from look_at_pasted(model, pics, body.question)
                if question is None:
                    return
                emb = search_model("embed")
                try:
                    got = build(dd, conn_for(dd, bid), bid, body.cards, question, history,
                                emb, emb.inst.embedder.name if emb else "", search_model("rerank"),
                                background=True, keep=body.keep, explain=body.explain)
                finally:
                    indexer.want(bid)
                got.attached = pics
                if got.mode != "explain":
                    yield from tasks_mod.run(model, got, body.question, history,
                                             board_tools(model, bid, pics))
                else:   # understood and planned from the conversation (DESIGN.md 89)
                    yield from tasks_mod.run_explain(model, got, body.question, history)
                yield from answer_events(model, got, question, history, body.think, hold=False)

            return stream_answer(model, with_pictures, warning, request,
                                 after=lambda: indexer.want(bid), hold=True)

        def understood():
            # the request understood and its steps done first (DESIGN.md 66);
            # held for the whole answer, its loop fallback included; a question
            # asked while a picture is being described waits its turn (60)
            # Explain more is not read first (DESIGN.md 80): its steps searched
            # the board it means not to search, and "two examples" read as a
            # list to extract opened the answer with "the cards have none"
            if ctx.mode != "explain":
                tools = own_tools(model, ctx.attached) if ctx.mode == "own" \
                    else board_tools(model, bid, ctx.attached)
                yield from tasks_mod.run(model, ctx, body.question, history, tools, known=body.task)
            else:       # its own chain: understand, plan, answer (DESIGN.md 89)
                yield from tasks_mod.run_explain(model, ctx, body.question, history)
            yield from answer_events(model, ctx, body.question, history, body.think, hold=False)

        return stream_answer(model, understood, warning, request, after=lambda: indexer.want(bid), hold=True)

    # ------------------------------------------------- what steps can do --
    # DESIGN.md 66: the tools a task's steps use, where the question is asked
    from . import calc as calc_mod
    from . import tasks as tasks_mod

    READ_PICTURE = ("Write out all the text in this picture exactly, in reading order, keeping its "
                    "headings, bullet points and their nesting. Then describe each figure, chart or "
                    "diagram in one or two sentences. Formulas in LaTeX between dollar signs. No preamble.")

    def picture_reader(model, pics):
        if not pics:
            return None

        def read(_what: str) -> str:
            out = []
            for i, p in enumerate(pics, 1):
                reply = model.chat([{"role": "user", "content": [
                    {"type": "text", "text": READ_PICTURE},
                    {"type": "image_url", "image_url": {"url": p.data_url}}]}],
                    max_tokens=900, think=False, temperature=0.1, timeout=tasks_mod.STEP_SECONDS)
                text = str(reply.get("text") or "").strip()
                out.append((f"PICTURE {i}\n" if len(pics) > 1 else "") + text)
            return "\n\n".join(out)
        return read

    def board_tools(model, bid: str, pics) -> "tasks_mod.Tools":
        from . import retrieve
        from .ask import board_index, card_text
        from .experts import STEP_BUDGET

        def search(query: str):
            conn = conn_for(dd, bid)
            g = read_graph(conn, bid)
            nodes = {n["id"]: n for n in g["nodes"]}
            emb = search_model("embed")
            index = board_index(dd, conn, bid, nodes, emb, emb.inst.embedder.name if emb else "",
                                background=True)
            found = retrieve.search(index, query, nodes, g["edges"], index.costs, emb,
                                    budget=STEP_BUDGET, reranker=search_model("rerank"))
            ids = found.ids[:8]
            return "\n\n".join(card_text(nodes[i], nodes) for i in ids), ids

        have = ("Cards from the person's board found for this request are already in front of the "
                "model; a step can search the board for more.")
        if pics:
            have += f" {len(pics)} picture{'s' if len(pics) > 1 else ''} pasted with the request."
        return tasks_mod.Tools(have, "the board", read=picture_reader(model, pics), search=search)

    def own_tools(model, pics) -> "tasks_mod.Tools":
        have = "No notes - the board is switched off; general knowledge only."
        if pics:
            have += f" {len(pics)} picture{'s' if len(pics) > 1 else ''} pasted with the request."
        return tasks_mod.Tools(have, read=picture_reader(model, pics))

    def look_at_pasted(model, pics, question: str):
        """Pasted pictures described in a few lines each (DESIGN.md 62) - said to
        the page, which keeps them with the question for later turns - and the
        question with them, to search and answer by. None if stopped meanwhile.
        The caller holds the model."""
        from .ask import check_citations, describe_pasted, with_pasted

        said = []
        for p in pics:
            said.append(describe_pasted(model, p))
            if model.cancelled():
                yield {"event": "done", **check_citations("", set()), "next": "", "nexts": [],
                       "stopped": True, "tokens_per_second": None}
                return None
        yield {"event": "pasted", "said": said}
        return with_pasted(question, said)

    def stream_answer(model, make, warning, request: Request, after=None,
                      hold: bool = False) -> StreamingResponse:
        """An answer as server-sent events - for a board and for an expert alike.

        The answer is made on its own thread and handed over through a queue.
        It used to be pulled piece by piece by the response itself - and when a
        browser hung up, this server never heard: its send to the closed
        connection waited forever, nothing pulled the next piece, and the model
        sat mid-answer holding the one slot, so every later question was told
        "still answering". Now the response can stall without stalling the
        model, and Stop reaches the model directly (ask/stop).

        `make` gives the events. hold=True: they are a run of model calls - an
        expert's plan, its steps and the answer (DESIGN.md 47) - and the model
        is held for the whole run, here, rather than call by call."""
        from starlette.concurrency import run_in_threadpool

        loading = not model.running()
        pieces: "queue.Queue[Optional[dict]]" = queue.Queue()

        def produce() -> None:
            held = False
            try:
                if hold:
                    held = take_turn(model)
                    if not held:
                        raise RuntimeError("still answering the last question")
                    model._cancel.clear()
                for item in make():
                    pieces.put(item)
            except Exception as exc:     # ModelError, ModelBusy, ExpertError: said, not thrown
                pieces.put({"event": "error", "message": str(exc)})
            finally:
                if held:
                    model._asking.release()
                pieces.put(None)
                if after is not None:
                    after()              # e.g. a moment to describe pictures, the model free

        threading.Thread(target=produce, daemon=True, name="mindboard-ask").start()

        async def events():
            try:
                while True:
                    # where the server does learn of a hang-up, stop at once
                    if await request.is_disconnected():
                        break
                    item = await run_in_threadpool(pieces.get)
                    if item is None:
                        break
                    name = item.pop("event")
                    if name == "context":
                        item["warning"] = warning
                        item["loading"] = loading
                    yield f"event: {name}\ndata: {json.dumps(item)}\n\n"
                    if name == "error":
                        break
            finally:
                model.cancel()           # no-op if the answer already ended

        return StreamingResponse(events(), media_type="text/event-stream",
                                 headers={"Cache-Control": "no-cache"})

    # ------------------------------------------------------- one file asked --
    # DESIGN.md 64: a file prepared - read, its figures described, indexed -
    # then asked, searched inside itself only. Temporary; boards untouched.
    from . import filechat

    files = filechat.FileChats(dd)
    app.state.files = files

    def file_or_404(fid: str) -> "filechat.FileSession":
        s = files.get(fid)
        if s is None:
            raise HTTPException(404, "this file's conversation has ended - open the file again")
        return s

    @app.post("/api/files")
    def api_file_open(file: Optional[UploadFile] = File(None), board: str = Form(""),
                      sha: str = Form(""), name: str = Form("")):
        """Start preparing a file: one added in the chat, or one on a board."""
        try:
            if file is not None:
                s = files.from_upload(file.file, file.filename or name)
            else:
                board_or_404(board)
                path = resolve(dd, conn_for(dd, board), board, sha)
                if path is None:
                    raise HTTPException(404, "that file is not on this computer")
                s = files.from_board(path, name, board, sha)
        except filechat.FileError as exc:
            raise HTTPException(400, str(exc))
        files.prepare(s, local_model, lambda: search_model("embed"),
                      lambda m: take_turn(m))
        return s.info()

    @app.get("/api/files/{fid}")
    def api_file(fid: str):
        return file_or_404(fid).info()

    @app.delete("/api/files/{fid}")
    def api_file_close(fid: str):
        return {"closed": files.close(fid)}

    @app.get("/api/files/{fid}/raw")
    def api_file_raw(fid: str):
        """The file itself - to open at a page (#page=12), or to add to a board."""
        s = file_or_404(fid)
        import mimetypes
        return FileResponse(s.path, filename=s.name,
                            media_type=mimetypes.guess_type(s.name)[0] or "application/octet-stream",
                            content_disposition_type="inline")

    @app.get("/api/files/{fid}/page/{page}")
    def api_file_page(fid: str, page: int, size: int = 360):
        s = file_or_404(fid)
        if s.kind != "pdf" or not 1 <= page <= max(s.pages, 1):
            raise HTTPException(404, "no such page")
        return FileResponse(files.thumb(s, page, max(120, min(size, 1200))), media_type="image/jpeg",
                            headers={"Cache-Control": "private, max-age=3600"})

    @app.post("/api/files/{fid}/ask")
    async def api_file_ask(fid: str, body: AskRequest, request: Request):
        """Ask the file: its best passages, and pages better seen than read,
        streamed like a board's answer. Reads only."""
        from starlette.concurrency import run_in_threadpool

        from .ask import AskError, Context, answer_events, take_pasted

        s = file_or_404(fid)
        history = [t.model_dump() for t in body.history]

        def prepare():
            if s.status != "ready":
                raise HTTPException(409, s.error or "the file is still being prepared")
            model = local_model()
            if model is None:
                raise HTTPException(503, "Ask your board is not set up yet - choose 6 in the "
                                         "Mindboard menu, or run: mindboard ai install")
            try:
                pasted = take_pasted(body.images)
            except AskError as exc:
                raise HTTPException(400, str(exc))
            if body.explain:
                # Explain more (DESIGN.md 89): nothing from the file - the
                # conversation about it and the model's own knowledge
                ctx = Context([], "", mode="explain")
                ctx.attached = pasted
                return model, ctx, model.memory_note(), []
            picked, how = files.find(s, body.question, search_model("embed"), search_model("rerank"))
            ctx = files.context(s, picked, how)
            ctx.attached = pasted
            return model, ctx, model.memory_note(), picked

        model, ctx, warning, picked = await run_in_threadpool(prepare)

        def run():
            if ctx.mode == "explain":
                yield from tasks_mod.run_explain(model, ctx, body.question, history)
                yield from answer_events(model, ctx, body.question, history, body.think, hold=False)
                return
            worked = ""
            # a spreadsheet (DESIGN.md 65): the model first decides whether the
            # question needs calculating over whole sheets, and the tools run
            if s.book is not None:
                from .sheets import calculated_text, decide

                calls, why, trouble = decide(model, s.book, body.question, history)
                if model.cancelled():
                    yield {"event": "done", "answer": "", "board": "", "beyond": "", "cited": [],
                           "dropped": [], "next": "", "nexts": [], "stopped": True,
                           "tokens_per_second": None}
                    return
                results = [s.book.run(c) for c in calls]
                yield {"event": "tools", "why": why, "trouble": trouble,
                       "calls": [{"tool": r.get("tool"), "label": r.get("label", ""),
                                  "said": r["said"], "error": r.get("error", "")} for r in results]}
                ctx.text = calculated_text(results, trouble) + ctx.text
            elif calc_mod.needs(body.question):
                # any other file (DESIGN.md 82): the model picks the numbers and
                # the operation, the calculator works it out - never the model
                calcs, trouble = calc_mod.decide(model, body.question, history, ctx.text)
                if model.cancelled():
                    return
                pages = calc_mod.page_texts(picked)
                results = [calc_mod.run(c, pages) for c in calcs]
                if results or trouble:
                    yield {"event": "tools", "why": "", "trouble": trouble,
                           "calls": [{"tool": "calculate", "label": r["label"], "said": r["said"],
                                      "error": r.get("error", "")} for r in results]}
                    # said with the question, last - before the passages, the
                    # answer twice did its own sum beside the calculator's
                    worked = calc_mod.calculated_text(results, trouble)
            # the request understood and its steps done (DESIGN.md 66)
            yield from tasks_mod.run(model, ctx, body.question, history, file_tools(model, s, ctx.attached))
            if worked:
                ctx.task_note = (ctx.task_note or "") + "\n\n(" + worked.strip() + ")"
            yield from answer_events(model, ctx, body.question, history, body.think, hold=False)

        return stream_answer(model, run, warning, request, hold=True)

    @app.post("/api/files/{fid}/check")
    async def api_file_check(fid: str, body: CheckRequest, request: Request):
        """Double check an answer about this file (DESIGN.md 82): each number
        looked up again on its page, each sum worked out again. Reads only;
        streamed as "check" events and a final "checked"."""
        from . import doublecheck

        s = file_or_404(fid)
        if s.status != "ready" or s.index is None:
            raise HTTPException(409, s.error or "the file is still being prepared")
        model = local_model()
        if model is None:
            raise HTTPException(503, "Ask your board is not set up yet")
        history = [t.model_dump() for t in body.history]

        def find(question: str):
            return files.find(s, question, search_model("embed"), search_model("rerank"))[0]

        def run():
            yield from doublecheck.check(model, s, body.question, body.answer, history, find)

        return stream_answer(model, run, model.memory_note(), request, hold=True)

    def file_tools(model, s, pics) -> "tasks_mod.Tools":
        def search(query: str):
            picked, _ = files.find(s, query, search_model("embed"), search_model("rerank"))
            return "\n\n".join(f"[{c.where}] {c.text}" for c in picked[:8]), []

        have = (f'The file "{s.name}": the passages that best match the request are already in front '
                "of the model; a step can search the file for more.")
        if s.book is not None:
            have += " Totals and counts over its sheets were already calculated where needed."
        if pics:
            have += f" {len(pics)} picture{'s' if len(pics) > 1 else ''} pasted with the request."
        return tasks_mod.Tools(have, "this file", read=picture_reader(model, pics), search=search)

    # ------------------------------------------------------------- experts --
    # DESIGN.md 40: experts span boards, so they live in the library
    from . import experts as experts_mod

    def expert_or_404(eid: str) -> dict:
        try:
            return experts_mod.get(dd, eid)
        except experts_mod.ExpertError:
            raise HTTPException(404, "no such expert")

    @app.post("/api/experts/{eid}/draft")
    def api_expert_draft(eid: str, body: DraftRequest):
        """A card drafted from an expert's answer (DESIGN.md 53, 55): as on a
        board, but across all of the expert's boards - the card it belongs
        with may be on any of them, and `board` says which. Writes nothing."""
        from .ask import draft_card

        expert = expert_or_404(eid)
        model = local_model()
        if model is None:
            raise HTTPException(503, "Ask your board is not set up yet")
        nodes: dict[str, dict] = {}
        board_of: dict[str, str] = {}
        for bid in expert.get("boards", []):
            if board_meta(dd, bid) is None:
                continue
            for n in read_graph(conn_for(dd, bid), bid)["nodes"]:
                nodes[n["id"]], board_of[n["id"]] = n, bid
        if not take_turn(model, SHORT_WAIT):
            raise HTTPException(409, "still answering the last question - try again in a moment")
        try:
            got = draft_card(model, nodes, body.question, body.answer, body.cited,
                             body.candidates, [t.model_dump() for t in body.history])
        finally:
            model._asking.release()
        return {**got, "board": board_of.get(got["link_to"], "")}

    @app.get("/api/experts")
    def api_experts():
        return {"experts": experts_mod.listing(dd), "shapes": experts_mod.shapes(dd)}

    @app.post("/api/experts")
    def api_expert_create(body: ExpertBody):
        try:
            return experts_mod.create(dd, body.model_dump(exclude_none=True))
        except experts_mod.ExpertError as exc:
            raise HTTPException(400, str(exc))

    @app.patch("/api/experts/{eid}")
    def api_expert_update(eid: str, body: ExpertBody):
        expert_or_404(eid)
        try:
            return experts_mod.update(dd, eid, body.model_dump(exclude_none=True))
        except experts_mod.ExpertError as exc:
            raise HTTPException(400, str(exc))

    @app.delete("/api/experts/{eid}")
    def api_expert_delete(eid: str):
        return {"deleted": experts_mod.delete(dd, eid)}

    # ------------------------------------------------------ the first page --
    # groups of boards, and the page's own theme and pattern (DESIGN.md 57)
    from . import home as home_mod

    def home_call(fn, *a):
        try:
            return fn(dd, *a)
        except home_mod.HomeError as exc:
            raise HTTPException(400, str(exc))

    @app.get("/api/home")
    def api_home():
        present = {b["id"] for b in list_boards(dd)}
        home = home_mod.load(dd)
        for g in home["groups"]:                 # a board deleted since is no longer counted
            g["boards"] = [b for b in g.get("boards", []) if b in present]
        return home

    @app.patch("/api/home/look")
    def api_home_look(body: dict):
        return home_mod.set_look(dd, body)

    @app.post("/api/home/groups")
    def api_home_group_add(body: dict):
        return home_call(home_mod.add_group, body)

    @app.patch("/api/home/groups/{gid}")
    def api_home_group_update(gid: str, body: dict):
        return home_call(home_mod.update_group, gid, body)

    @app.delete("/api/home/groups/{gid}")
    def api_home_group_delete(gid: str):
        return {"deleted": home_mod.delete_group(dd, gid)}

    @app.post("/api/home/place")
    def api_home_place(body: dict):
        board = str(body.get("board") or "")
        board_or_404(board)
        return home_call(home_mod.place, board, body.get("group") or None)

    # ------------------------------------------------------- your themes --
    # named themes of your own, offered on every board (DESIGN.md 52)
    from . import themes as themes_mod

    @app.get("/api/themes")
    def api_themes():
        return {"themes": themes_mod.load(dd)}

    @app.post("/api/themes")
    def api_theme_save(body: dict):
        try:
            return themes_mod.save(dd, body)
        except themes_mod.ThemeError as exc:
            raise HTTPException(400, str(exc))

    @app.delete("/api/themes/{tid}")
    def api_theme_delete(tid: str):
        return {"deleted": themes_mod.delete(dd, tid)}

    @app.post("/api/experts/guide")
    def api_experts_guide(body: GuideRequest):
        """Who can help with this question - the experts whose boards answer
        it best, and why. Reads only."""
        model = local_model() if body.why else None
        if model is not None and not take_turn(model, SHORT_WAIT):
            raise HTTPException(409, "still answering the last question - try again in a moment")
        try:
            emb = search_model("embed")
            return experts_mod.guide(dd, body.question, model, emb,
                                     emb.inst.embedder.name if emb else "", search_model("rerank"))
        finally:
            if model is not None:
                model._asking.release()

    @app.post("/api/experts/{eid}/ask")
    async def api_expert_ask(eid: str, body: AskRequest, request: Request):
        """Ask one expert: its boards searched together, answered in its voice.
        Streams like a board's answer. Reads only."""
        from starlette.concurrency import run_in_threadpool

        from .ask import AskError, take_pasted

        expert = expert_or_404(eid)
        history = [t.model_dump() for t in body.history]

        def prepare():
            model = local_model()
            if model is None:
                raise HTTPException(503, "Ask your board is not set up yet - choose 6 in the "
                                         "Mindboard menu, or run: mindboard ai install")
            if model._asking.locked():
                # a conversation: the newest question replaces the one being
                # answered - spoken over it, or asked again (DESIGN.md 45).
                # The run below waits for the slot (60): the answer stops at
                # once, a picture being described finishes first
                model.cancel()
            try:
                pics = take_pasted(body.images)           # DESIGN.md 62
            except AskError as exc:
                raise HTTPException(400, str(exc))
            emb = search_model("embed")
            lib = experts_mod.library(dd, expert, emb, emb.inst.embedder.name if emb else "")
            if not lib.nodes:
                raise HTTPException(400, "this expert's boards have no cards yet")
            return model, emb, lib, model.memory_note(), pics

        model, emb, lib, warning, pics = await run_in_threadpool(prepare)
        reranker = search_model("rerank")

        def run():
            question = body.question
            if pics:
                question = yield from look_at_pasted(model, pics, question)
                if question is None:
                    return
            # planned (DESIGN.md 47): the plan, its steps and the answer, streamed
            # as they happen; anything that goes wrong on the way is said as an error
            yield from experts_mod.answer(model, dd, expert, lib, question, history, emb,
                                          emb.inst.embedder.name if emb else "", reranker, body.think,
                                          attached=pics)

        def after():
            for bid in lib.indexes:
                indexer.want(bid)

        return stream_answer(model, run, warning, request, after=after, hold=True)

    # --------------------------------------------------------------- voice --
    @app.get("/api/voice")
    def api_voice():
        from . import voice
        from . import listen, turn
        return {"installed": voice.installed(), "cast": voice.CAST, "listen": voice.can_listen(),
                "turn": turn.installed(), "talk": voice.can_listen() and listen.installed()}

    @app.post("/api/voice/listen")
    async def api_voice_listen(request: Request):
        """A short recording (16 kHz WAV) turned into words by whisper.cpp,
        on this computer. The audio is not kept."""
        from starlette.concurrency import run_in_threadpool

        from . import voice
        wav = await request.body()
        if not wav or len(wav) > 8_000_000:
            raise HTTPException(400, "a recording of up to about four minutes")
        try:
            return {"text": await run_in_threadpool(voice.transcribe, wav)}
        except voice.VoiceError as exc:
            raise HTTPException(400, str(exc))

    @app.post("/api/voice/turn")
    async def api_voice_turn(request: Request):
        """Have you finished speaking? Smart Turn reads the sound of the turn so
        far (16 kHz WAV, its last 8 seconds count) and says how likely it is
        that it is complete (DESIGN.md 44). On this computer; nothing is kept."""
        from starlette.concurrency import run_in_threadpool

        from . import turn
        wav = await request.body()
        if not wav or len(wav) > 2_000_000:
            raise HTTPException(400, "a recording of up to about a minute")
        if not turn.installed():
            raise HTTPException(400, "hands-free talking is not set up - run: mindboard ai voice")
        try:
            pcm = turn.pcm_from_wav(wav)
        except Exception:
            raise HTTPException(400, "expected 16 kHz mono 16-bit audio")
        p = await run_in_threadpool(turn.probability, pcm)
        return {"complete": p > turn.THRESHOLD, "probability": round(p, 4)}

    @app.websocket("/api/voice/stream")
    async def api_voice_stream(ws: WebSocket):
        """A spoken conversation (DESIGN.md 45). The page streams the microphone
        - 16 kHz mono 16-bit, through its echo cancellation - and is told what
        happened: speech (you began), pause, writing (your turn seems over),
        reopen (you went on), partial (your words so far), turn (your words,
        to ask), nothing (it was not words). Turns are decided by Silero VAD
        and Smart Turn, the words written by whisper.cpp - all on this
        computer. Nothing is kept."""
        import asyncio
        from urllib.parse import urlparse

        from starlette.websockets import WebSocketDisconnect

        from . import listen, voice
        from .turn import RATE

        # the HTTP gate does not see WebSockets: the same token, and only from this page
        supplied = ws.query_params.get("t") or ws.cookies.get("mb_token")
        origin = urlparse(ws.headers.get("origin", "")).hostname
        if supplied != token or (origin and origin not in {"127.0.0.1", "localhost", "::1", ws.url.hostname}):
            await ws.close(code=4401)
            return
        await ws.accept()
        if not (voice.can_listen() and listen.installed()):
            await ws.send_json({"type": "error", "message": "talking is not set up - run: mindboard ai voice"})
            await ws.close()
            return
        lis = await asyncio.to_thread(listen.listener)
        out: "asyncio.Queue[Optional[dict]]" = asyncio.Queue()
        state = {"rev": 0, "said": 0.0}
        writing: Optional[asyncio.Task] = None
        partial: Optional[asyncio.Task] = None

        def wav(pcm: "np.ndarray") -> bytes:
            import io
            import wave
            buf = io.BytesIO()
            with wave.open(buf, "wb") as w:
                w.setnchannels(1)
                w.setsampwidth(2)
                w.setframerate(RATE)
                w.writeframes((np.clip(pcm, -1, 1) * 32767).astype("<i2").tobytes())
            return buf.getvalue()

        async def words(pcm) -> str:
            try:
                return listen.clean_heard(await asyncio.to_thread(voice.transcribe, wav(pcm)))
            except voice.VoiceError:
                return ""

        async def send_partial(rev: int, pcm) -> None:
            text = await words(pcm)
            if text and rev == state["rev"] and lis.open:
                out.put_nowait({"type": "partial", "text": text})

        async def commit(rev: int, task: asyncio.Task) -> None:
            text = await task
            if rev == state["rev"]:
                out.put_nowait({"type": "turn", "text": text} if text else {"type": "nothing"})

        async def sender() -> None:
            while (msg := await out.get()) is not None:
                await ws.send_json(msg)

        sending = asyncio.create_task(sender())
        try:
            while True:
                data = await ws.receive_bytes()
                pcm = np.frombuffer(data[: len(data) // 2 * 2], dtype="<i2").astype(np.float32) / 32768.0
                for e in await asyncio.to_thread(lis.feed, pcm):
                    kind = e["type"]
                    if kind == "speech":
                        state["said"] = 0.0
                        out.put_nowait({"type": "speech"})
                    elif kind == "pause":
                        out.put_nowait({"type": "pause"})
                    elif kind == "end":
                        state["rev"] += 1
                        writing = asyncio.create_task(words(e["audio"]))
                        out.put_nowait({"type": "writing"})
                    elif kind == "reopen":
                        state["rev"] += 1                       # that ending was not one
                        out.put_nowait({"type": "reopen"})
                    elif kind == "commit" and writing is not None:
                        asyncio.create_task(commit(state["rev"], writing))
                # your words so far, about every second of speech
                if lis.open and (partial is None or partial.done()):
                    pcm_so_far = lis.turn_audio()
                    secs = len(pcm_so_far) / RATE
                    if secs - state["said"] >= 1.0:
                        state["said"] = secs
                        partial = asyncio.create_task(send_partial(state["rev"], pcm_so_far))
        except WebSocketDisconnect:
            pass
        finally:
            out.put_nowait(None)
            await asyncio.gather(sending, return_exceptions=True)

    @app.post("/api/voice/speak")
    def api_voice_speak(body: SpeakRequest):
        """One sentence spoken by Kokoro, on this computer (DESIGN.md 41)."""
        from fastapi.responses import Response

        from . import voice
        try:
            return Response(voice.speak(body.text, body.voice, body.speed), media_type="audio/wav",
                            headers={"Cache-Control": "no-store"})
        except voice.VoiceError as exc:
            raise HTTPException(400, str(exc))

    @app.post("/api/experts/ask/stop")
    def api_expert_ask_stop():
        """Stop an expert's answer - the Stop button, or speaking over it."""
        model = held.get("model")
        if model is not None:
            model.cancel()
        return {"stopped": model is not None}

    @app.post("/api/boards/{bid}/ask/stop")
    def api_ask_stop(bid: str):
        """Stop the answer being written. The browser's Stop calls this as well
        as hanging up, because a hang-up alone is not always heard."""
        board_or_404(bid)
        model = held.get("model")
        if model is not None:
            model.cancel()
        return {"stopped": model is not None}

    # ------------------------------------------------------- import/export --
    @app.get("/api/boards/{bid}/export")
    def api_export(bid: str):
        meta = board_or_404(bid)
        tmp = Path(tempfile.mkdtemp()) / f"{SAFE_NAME.sub('_', meta['title']) or 'board'}.mindboard"
        export_board(dd, bid, tmp)
        return FileResponse(
            tmp, media_type="application/zip", filename=tmp.name,
            background=BackgroundTask(lambda: shutil.rmtree(tmp.parent, ignore_errors=True)),
        )

    @app.get("/api/backup/check")
    def api_backup_check():
        """What a backup made now would lack: the files on the boards found
        nowhere on this computer (DESIGN.md 49). Writes nothing."""
        return check_files(dd)

    @app.get("/api/backup")
    def api_backup():
        """Every board, media included, as one ordinary zip. Files found
        nowhere are listed inside it (MISSING-FILES.txt) and counted here."""
        tmp = Path(tempfile.mkdtemp()) / backup_filename()
        result = create_backup(dd, tmp)
        return FileResponse(
            tmp, media_type="application/zip", filename=tmp.name,
            headers={"X-Mindboard-Missing-Files": str(len(result["missing"]))},
            background=BackgroundTask(lambda: shutil.rmtree(tmp.parent, ignore_errors=True)),
        )

    @app.post("/api/boards/import")
    async def api_import(file: UploadFile = File(...), mode: str = Form("skip")):
        """Takes either one .mindboard bundle or a whole backup zip."""
        data = await file.read()
        tmp = Path(tempfile.mkdtemp()) / "incoming.zip"
        tmp.write_bytes(data)
        try:
            if is_backup(tmp):
                result = restore_backup(dd, tmp, mode=mode)
                return {"kind": "backup", **result}
            return {"kind": "board", **import_bundle(dd, tmp)}
        except BundleError as exc:
            raise HTTPException(400, str(exc))
        except Exception as exc:
            raise HTTPException(400, f"could not read that file: {exc}")
        finally:
            shutil.rmtree(tmp.parent, ignore_errors=True)

    # -------------------------------------------------------------- static --
    index = WEB_DIR / "index.html"
    if index.exists():
        assets_dir = WEB_DIR / "assets"
        if assets_dir.exists():
            app.mount("/assets", StaticFiles(directory=assets_dir), name="static-assets")

        @app.get("/{full_path:path}")
        def spa(full_path: str):
            # an address under /api/ that no route answers is a missing route -
            # most often a server older than the page (DESIGN.md 75) - not a page
            if full_path == "api" or full_path.startswith("api/"):
                raise HTTPException(404, "Mindboard needs restarting - this page is newer than "
                                         "the server it is talking to")
            candidate = WEB_DIR / full_path
            if full_path and candidate.is_file() and WEB_DIR in candidate.resolve().parents:
                return FileResponse(candidate)
            # The page names this build's scripts. Sent without a caching rule, a
            # browser kept an old copy after an update and ran the old interface
            # until a hard refresh; "no-cache" makes it ask each time - a quick
            # "not modified" when nothing changed. The scripts it names carry a
            # hash in their names, so they can be cached for good.
            return FileResponse(index, media_type="text/html", headers={"Cache-Control": "no-cache"})
    else:
        @app.get("/{full_path:path}")
        def no_ui(full_path: str):
            if full_path == "api" or full_path.startswith("api/"):
                raise HTTPException(404, "no such route")
            return Response(
                "<h1 style='font:600 16px system-ui;padding:2rem'>Mindboard backend is running, "
                "but the interface was not built.<br><small style='font-weight:400'>Run "
                "<code>cd web &amp;&amp; npm install &amp;&amp; npm run build</code></small></h1>",
                media_type="text/html", status_code=200,
            )

    return app
