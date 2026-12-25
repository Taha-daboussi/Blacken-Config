import json
import os
import re
import subprocess
import threading
import time
import traceback
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

import panes
import store
import summary

HERE = os.path.dirname(os.path.abspath(__file__))
LOCAL = "here"
FRESH = 15
PANE_STATUS = {"blocked": "waiting", "working": "working"}
TIMEOUT = panes.TIMEOUT
EVERY = 30
QUIET = 20
RETRY = 600
LIVE = ("waiting", "working", "idle")


def remote_machines():
    if not panes.installed():
        return []
    return [{"name": m["name"], "state": m["state"], "why": m.get("why")} for m in panes.hc_json("machine", "ls")["machines"]]


def terminals():
    if not panes.installed():
        return {}
    live = {}
    for t in panes.hc_json("ls")["terminals"]:
        machine, _, address = t["address"].rpartition("/")
        if t.get("state") == "live":
            live[(machine or LOCAL, address)] = {"status": t.get("status"), "where": t.get("where"), "agent": t.get("agent")}
    return live


def run_store(machine, *args):
    if machine == LOCAL:
        return store.main(list(args))
    with open(os.path.join(HERE, "store.py"), encoding="utf-8") as f:
        out = subprocess.run(["hc", "exec", "-i", "--timeout", str(TIMEOUT - 5), "--on", machine, "python3", "-", *args],
                             stdin=f, capture_output=True, timeout=TIMEOUT)
    text = out.stdout.decode("utf-8", "replace").strip()
    try:
        reply = json.loads(text)
    except ValueError:
        raise store.StoreError((out.stderr.decode("utf-8", "replace").strip() or text or "no answer")[:300])
    if "ok" not in reply:
        error = reply.get("error") or "no answer"
        raise store.StoreError(error.get("message", str(error)) if isinstance(error, dict) else error)
    return reply["ok"]


def status_of(task, pane, tmux_live):
    if task["label"] == "closed":
        return "done"
    if pane and pane["status"] == "working":
        return "working"
    if (pane or tmux_live) and task["waiting"] or pane and pane["status"] == "blocked":
        return "waiting"
    if task["n"] == 10 and not task["waiting"]:
        return "done"
    if tmux_live:
        return "working"
    return "idle" if pane else "gone"


def attach_live(machine, snap, live):
    tmux = set(snap.get("tmux") or [])
    for t in snap["tasks"]:
        pane = live.get((machine, t["terminal"])) if t["terminal"] else None
        t["machine"] = machine
        t["status"] = status_of(t, pane, t["terminal"] in tmux)
        t["pane"] = bool(pane)
        t["where"] = pane["where"] if pane else None
    return snap


def main_threads(machine, live):
    return [{"id": f"main-{a}", "terminal": a, "machine": machine, "repo": p["where"].rpartition(" / ")[0], "where": p["where"],
             "pane": True, "status": PANE_STATUS.get(p["status"], "idle")}
            for (m, a), p in sorted(live.items()) if m == machine and p["agent"] == "claude-code" and panes.is_main(p["where"])]


class Board:
    def __init__(self):
        self.lock = threading.Lock()
        self.state = {"machines": [], "at": 0, "errors": []}
        self.reading = threading.Lock()
        self.typing = threading.Lock()
        self.stale = False
        self.files, self.built, self.failed = {}, {}, {}

    def old(self):
        return self.stale or time.time() - self.state["at"] > FRESH

    def collect(self):
        errors, live, machines = [], {}, []
        try:
            live = terminals()
        except (store.StoreError, OSError, ValueError, subprocess.TimeoutExpired) as e:
            errors.append(str(e))
        try:
            machines = remote_machines()
        except (store.StoreError, OSError, ValueError, subprocess.TimeoutExpired) as e:
            errors.append(str(e))

        def one(m):
            row = {"name": m["name"], "error": None, "data": None}
            if m["state"] != "connected":
                row["error"] = m.get("why") or m["state"]
                return row
            try:
                row["data"] = attach_live(m["name"], run_store(m["name"], "snapshot"), live)
                row["data"]["mains"] = main_threads(m["name"], live)
            except (store.StoreError, OSError, subprocess.TimeoutExpired) as e:
                row["error"] = str(e)
            return row

        rows = [{"name": LOCAL, "state": "connected"}] + machines
        with ThreadPoolExecutor(max_workers=len(rows)) as pool:
            found = list(pool.map(one, rows))
        self.files = {(m["name"], t["id"]): t.pop("files", {}) for m in found if m["data"] for t in m["data"]["tasks"]}
        whys = [why for _, why in list(self.failed.values())]
        errors += [f"No short version for the notes of {whys.count(w)} task(s), next try in {RETRY // 60} minutes: {w}" for w in sorted(set(whys))]
        return {"machines": found, "at": int(time.time()), "errors": errors}

    def new_notes(self):
        jobs = []
        for m in self.state["machines"]:
            for t in m["data"]["tasks"] if m["data"] else []:
                key = (m["name"], t["id"])
                names = {n: at for n, at in self.files.get(key, {}).items()
                         if self.built.get((*key, n)) != at and m["data"]["now"] - at >= QUIET}
                if t["status"] in LIVE and names and time.time() - self.failed.get(key, (0, ""))[0] >= RETRY:
                    jobs.append((LIVE.index(t["status"]), key, names))
        return [(key, names) for _, key, names in sorted(jobs, key=lambda j: j[0])]

    def build(self, job):
        key, names = job
        try:
            for note in run_store(key[0], "detail", key[1])["notes"]:
                if note["name"] in names:
                    if len(note["text"]) >= summary.BRIEF:
                        summary.make(*key, note["name"], note["text"])
                    self.built[(*key, note["name"])] = names[note["name"]]
            self.failed.pop(key, None)
        except (store.StoreError, OSError, subprocess.TimeoutExpired) as e:
            self.failed[key] = (time.time(), str(e))

    def keep(self):
        while True:
            try:
                self.refresh()
                with ThreadPoolExecutor(max_workers=2) as pool:
                    list(pool.map(self.build, self.new_notes()))
                self.failed.pop(None, None)
            except Exception as e:
                traceback.print_exc()
                self.failed[None] = (time.time(), str(e))
            time.sleep(EVERY)

    def refresh(self):
        if not self.reading.acquire(blocking=not self.state["at"]):
            return
        try:
            while self.old():
                self.stale = False
                state = self.collect()
                with self.lock:
                    if not self.stale:
                        self.state = state
        finally:
            self.reading.release()

    def get(self):
        at = self.state["at"]
        if not at:
            self.refresh()
        elif self.old():
            threading.Thread(target=self.refresh, daemon=True).start()
        with self.lock:
            return self.state

    def known(self, machine):
        return machine == LOCAL or any(m["name"] == machine for m in self.get()["machines"])

    def detail(self, machine, name):
        out = run_store(machine, "detail", name)
        for note in out["notes"]:
            note["brief"] = len(note["text"]) < summary.BRIEF
            note["short"] = summary.saved(machine, name, note["name"], note["text"])
        return out

    def short(self, machine, name, wanted):
        for note in run_store(machine, "detail", name)["notes"]:
            if note["name"] == wanted:
                return {"short": summary.make(machine, name, wanted, note["text"])}
        raise store.StoreError("This task has no such note now.")

    def mark(self, machine, cid, state):
        record = run_store(machine, "mark", cid, state)
        with self.lock:
            for m in self.state["machines"]:
                if m["name"] == machine and m["data"]:
                    m["data"]["complaints"] = [record if c["id"] == cid else c for c in m["data"]["complaints"]]
        return record

    def task(self, state, machine, name):
        for m in state["machines"]:
            for t in m["data"]["tasks"] + m["data"].get("mains", []) if m["name"] == machine and m["data"] else []:
                if t["id"] == name:
                    return t
        return None

    def pane(self, machine, name):
        t = self.task(self.get(), machine, name)
        if not t or t["status"] != "waiting" or not t["pane"]:
            return None
        return t["terminal"] if machine == LOCAL else f"{machine}/{t['terminal']}"

    def works(self, machine, name):
        with self.lock:
            self.stale = True
            t = self.task(self.state, machine, name)
            if t:
                t.update(status="working", waiting=False, wait_msg="")

    def thread(self, machine, name):
        t = self.task(self.get(), machine, name)
        if not t or not name.startswith("main-"):
            raise store.StoreError("This main thread is closed.")
        return t, t["terminal"] if machine == LOCAL else f"{machine}/{t['terminal']}"

    def chat(self, machine, name):
        t, address = self.thread(machine, name)
        state, pid = panes.main_pane(address)
        t["status"] = PANE_STATUS.get(state, "idle")
        return {"status": t["status"], "messages": run_store(machine, "chat", pid)}

    def say(self, machine, name, text):
        if not self.typing.acquire(blocking=False):
            raise store.StoreError("The board sends another answer now. Try again in a few seconds.")
        try:
            return panes.say(self.thread(machine, name)[1], text)
        finally:
            self.stale = True
            self.typing.release()

    def ask(self, machine, name):
        address = self.pane(machine, name)
        if not address:
            self.stale = True
            return {"mode": "busy"}
        found = panes.ask(address, lambda pid, what="talk": run_store(machine, what, pid))
        if found["mode"] == "busy":
            self.works(machine, name)
        return found

    def reply(self, machine, name, seen, answers):
        if not self.typing.acquire(blocking=False):
            raise store.StoreError("The board sends another answer now. Try again in a few seconds.")
        try:
            address = self.pane(machine, name)
            if not address:
                raise store.StoreError("This task does not wait for you now.")
            out = panes.answer(address, lambda pid, what="talk": run_store(machine, what, pid), seen, answers)
            self.works(machine, name)
            return out
        finally:
            self.stale = True
            self.typing.release()


def handler(board, port):
    hosts = {f"127.0.0.1:{port}", f"localhost:{port}"}

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            return

        def reply(self, code, body, kind="application/json"):
            data = body if isinstance(body, bytes) else json.dumps(body, ensure_ascii=False).encode()
            self.send_response(code)
            self.send_header("Content-Type", f"{kind}; charset=utf-8")
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Content-Security-Policy",
                             "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; "
                             "connect-src 'self'; img-src data:; frame-ancestors 'none'; base-uri 'none'")
            self.end_headers()
            self.wfile.write(data)

        def answer(self, work):
            try:
                self.reply(200, work())
            except (store.StoreError, OSError, subprocess.TimeoutExpired) as e:
                self.reply(502, {"error": str(e)})

        def do_GET(self):
            if self.headers.get("Host") not in hosts:
                return self.reply(403, {"error": "wrong host"})
            url = urlparse(self.path)
            query = {k: v[0] for k, v in parse_qs(url.query).items()}
            if url.path == "/":
                with open(os.path.join(HERE, "page.html"), "rb") as f:
                    return self.reply(200, f.read(), "text/html")
            if url.path == "/api/state":
                return self.answer(board.get)
            if url.path in ("/api/task", "/api/ask", "/api/chat"):
                machine, task = query.get("machine", ""), query.get("task", "")
                if not board.known(machine) or not store.SAFE.match(task):
                    return self.reply(400, {"error": "unknown machine or bad task name"})
                work = {"/api/task": board.detail, "/api/ask": board.ask, "/api/chat": board.chat}[url.path]
                return self.answer(lambda: work(machine, task))
            return self.reply(404, {"error": "not found"})

        def do_POST(self):
            origin = self.headers.get("Origin")
            if self.headers.get("Host") not in hosts or (origin and urlparse(origin).netloc not in hosts):
                return self.reply(403, {"error": "wrong host or origin"})
            if self.headers.get("X-Dispatch-Board") != "1":
                return self.reply(403, {"error": "the X-Dispatch-Board header is missing"})
            if self.path not in ("/api/complaint", "/api/answer", "/api/summary", "/api/say"):
                return self.reply(404, {"error": "not found"})
            size = self.headers.get("Content-Length") or "0"
            if not re.fullmatch(r"\d{1,5}", size):
                return self.reply(400, {"error": "bad body size"})
            try:
                body = json.loads(self.rfile.read(int(size)))
                machine = str(body["machine"])
                if self.path == "/api/answer":
                    task, seen, answers = str(body["task"]), str(body["id"]), [dict(a) for a in body["answers"]]
                elif self.path == "/api/say":
                    task, text = str(body["task"]), str(body["text"])
                elif self.path == "/api/summary":
                    task, note = str(body["task"]), str(body["note"])
                else:
                    cid, state = str(body["id"]), str(body["state"])
            except (ValueError, KeyError, TypeError):
                return self.reply(400, {"error": "a field is missing, or the body is not JSON"})
            if not board.known(machine):
                return self.reply(400, {"error": "unknown machine"})
            if self.path == "/api/summary":
                if not store.SAFE.match(task) or note not in store.NOTES:
                    return self.reply(400, {"error": "bad task or note name"})
                return self.answer(lambda: board.short(machine, task, note))
            if self.path in ("/api/answer", "/api/say"):
                if not store.SAFE.match(task):
                    return self.reply(400, {"error": "bad task name"})
                if self.path == "/api/say":
                    return self.answer(lambda: board.say(machine, task, text))
                return self.answer(lambda: board.reply(machine, task, seen, answers))
            if not store.SAFE.match(cid) or state not in store.MARKS:
                return self.reply(400, {"error": "bad complaint id or bad state"})
            return self.answer(lambda: board.mark(machine, cid, state))

    return Handler


def serve(port):
    board = Board()
    server = ThreadingHTTPServer(("127.0.0.1", port), handler(board, port))
    server.daemon_threads = True
    threading.Thread(target=board.keep, daemon=True).start()
    return server
