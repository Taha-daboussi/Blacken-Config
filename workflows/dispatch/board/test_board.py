import http.client
import importlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
BIN = os.path.join(HERE, "..", "bin")
sys.path.insert(0, HERE)
import server
import store


class Base(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.root)
        self.env = dict(os.environ, HOME=self.root, XDG_DATA_HOME=f"{self.root}/data", XDG_STATE_HOME=f"{self.root}/state",
                        XDG_CONFIG_HOME=f"{self.root}/config", CLAUDE_CONFIG_DIR=f"{self.root}/claude")
        for k in ("HC_TERMINAL_ID", "DISPATCH_TASK_DIR", "DISPATCH_WORKTREE"):
            self.env.pop(k, None)
        old = dict(os.environ)
        self.addCleanup(lambda: (os.environ.clear(), os.environ.update(old), importlib.reload(store)))
        os.environ.clear()
        os.environ.update(self.env)
        importlib.reload(store)
        self.repo = f"{self.root}/shop"
        subprocess.run(["git", "init", "-q", self.repo], check=True)
        self.write("config/dispatch/shop/BLACKFILE.md", "x")

    def write(self, path, text):
        path = os.path.join(self.root, path)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w", encoding="utf-8") as f:
            f.write(text)
        return path

    def task(self, name, *rows):
        self.write(f"data/dispatch/{name}/steps.tsv", "".join("\t".join(map(str, r)) + "\n" for r in rows))

    def complain(self, task="shop-a", *extra):
        env = dict(self.env, DISPATCH_TASK_DIR=f"{self.root}/data/dispatch/{task}", DISPATCH_WORKTREE=self.repo)
        return subprocess.run([sys.executable, "-B", f"{BIN}/dispatch-complain", "Flaky test", "--what", "it failed", "--reproduce", "run it",
                               "--cost", "10 min", *extra], env=env, capture_output=True, text=True)


class Tasks(Base):
    def test_task_uses_the_newest_record_and_its_own_steps(self):
        self.task("shop-a", (100, 1, "intake", 0), (200, 2, "plan", 1))
        rec = {"n": 2, "label": "plan", "waiting": True, "wait_msg": "Approve?", "since": 200, "title": "New", "terminal": "t2",
               "task_dir": f"{self.root}/data/dispatch/shop-a"}
        self.write("data/dispatch/steps.json", json.dumps({"new": rec, "old": dict(rec, since=150, title="Old", terminal="t1")}))
        t, = store.tasks()
        self.assertEqual((t["title"], t["repo"], t["n"], t["wait_msg"], t["terminal"]), ("New", "shop", 2, "Approve?", "t2"))

    def test_status(self):
        t = {"label": "review", "n": 6, "waiting": False}
        ask = dict(t, waiting=True)
        self.assertEqual(server.status_of(t, {"status": "working"}, False), "working")
        self.assertEqual(server.status_of(ask, {"status": "done"}, False), "waiting")
        self.assertEqual(server.status_of(t, {"status": "done"}, False), "idle")
        self.assertEqual(server.status_of(ask, None, False), "gone")
        self.assertEqual(server.status_of(ask, None, True), "waiting")
        self.assertEqual(server.status_of({"label": "closed", "n": 10, "waiting": False}, None, False), "done")

    def test_notes_are_cut_and_names_cannot_leave_the_folder(self):
        self.task("shop-a", (100, 1, "intake", 0))
        self.write("data/dispatch/shop-a/handoff.md", "x" * (store.NOTE_LIMIT + 5))
        note, = store.detail("shop-a")["notes"]
        self.assertEqual((len(note["text"]), note["cut"]), (store.NOTE_LIMIT, True))
        for bad in ("../shop-a", "..", "/etc", "a/b", ""):
            with self.assertRaises(store.StoreError):
                store.detail(bad)


class Complaints(Base):
    def test_two_for_each_task(self):
        self.task("shop-a", (100, 7, "e2e", 0))
        self.assertEqual([self.complain().returncode for _ in range(3)], [0, 0, 1])
        self.assertIn("already has 2", self.complain().stderr)
        self.assertEqual(self.complain("shop-b").returncode, 0)
        first = store.complaints()[0]
        self.assertEqual((first["id"], first["repo"], first["step"], first["state"]), ("shop-a-1", "shop", "7 e2e", "open"))
        self.assertEqual(os.path.realpath(first["main"]), os.path.realpath(self.repo))

    def test_outside_a_task_it_fails(self):
        out = subprocess.run([sys.executable, "-B", f"{BIN}/dispatch-complain", "x", "--what", "x", "--reproduce", "x", "--cost", "x"],
                             env=self.env, capture_output=True, text=True)
        self.assertEqual(out.returncode, 1)
        self.assertIn("not in a dispatch pane", out.stderr)


class Night(Base):
    def night(self, code, *args):
        folder = os.path.join(self.root, "board-copy")
        shutil.copytree(os.path.join(HERE, ".."), folder, dirs_exist_ok=True)
        stub = f"{folder}/bin/dispatch"
        with open(stub, "w") as f:
            f.write(f'#!/bin/sh\nfor a in "$@"; do printf "%s\\n" "$a"; done >>"{self.root}/calls"\necho "no pane" >&2\nexit {code}\n')
        return subprocess.run([sys.executable, "-B", f"{folder}/bin/dispatch-night", *args], env=self.env, capture_output=True, text=True)

    def calls(self):
        return store.read_text(f"{self.root}/calls") or ""

    def test_only_the_marked_complaints_start_and_only_once(self):
        self.complain(), self.complain()
        store.mark("shop-a-1", "tonight")
        self.assertEqual(self.night(0, "--dry-run").returncode, 0)
        self.assertEqual(self.calls(), "")
        self.assertEqual(self.night(0).returncode, 0)
        self.assertIn("Complaint shop-a-1", self.calls())
        self.assertNotIn("shop-a-2", self.calls())
        self.assertIn("Do not merge the PR", self.calls())
        self.assertEqual([c["state"] for c in store.complaints()], ["started", "open"])
        before = self.calls()
        self.night(0)
        self.assertEqual(self.calls(), before)
        with self.assertRaises(store.StoreError):
            store.mark("shop-a-1", "tonight")

    def test_a_failed_start_keeps_the_error(self):
        self.complain()
        store.mark("shop-a-1", "tonight")
        self.assertEqual(self.night(1).returncode, 1)
        c, = store.complaints()
        self.assertEqual((c["state"], c["error"]), ("failed", "no pane"))


class Cache(unittest.TestCase):
    def test_two_pages_at_the_start_share_one_read(self):
        board, reads = server.Board(), []

        def collect():
            reads.append(1)
            time.sleep(0.2)
            return {"machines": ["x"], "at": int(time.time()), "errors": []}

        board.collect = collect
        got = []
        pages = [threading.Thread(target=lambda: got.append(board.get()["machines"])) for _ in range(3)]
        [p.start() for p in pages]
        [p.join() for p in pages]
        self.assertEqual((got, len(reads)), ([["x"]] * 3, 1))


class Web(Base):
    def setUp(self):
        super().setUp()
        self.complain()
        board = server.Board()
        board.collect = lambda: {"machines": [{"name": "here", "error": None, "data": store.snapshot()}], "at": int(time.time()), "errors": []}
        self.srv = server.ThreadingHTTPServer(("127.0.0.1", 0), None)
        self.port = self.srv.server_address[1]
        self.srv.RequestHandlerClass = server.handler(board, self.port)
        threading.Thread(target=self.srv.serve_forever, daemon=True).start()
        self.addCleanup(self.srv.server_close)
        self.addCleanup(self.srv.shutdown)

    def call(self, method, path, body=None, **headers):
        c = http.client.HTTPConnection("127.0.0.1", self.port)
        c.request(method, path, json.dumps(body) if body else None, {k.replace("_", "-"): v for k, v in headers.items()})
        r = c.getresponse()
        out = r.status, r.read().decode()
        c.close()
        return out

    def test_mark_from_the_page(self):
        body = {"machine": "here", "id": "shop-a-1", "state": "tonight"}
        self.assertEqual(self.call("POST", "/api/complaint", body, X_Dispatch_Board="1")[0], 200)
        self.assertEqual(store.complaints()[0]["state"], "tonight")
        self.assertIn('"tonight"', self.call("GET", "/api/state")[1])

    def test_other_sites_cannot_read_or_write(self):
        body = {"machine": "here", "id": "shop-a-1", "state": "tonight"}
        self.assertEqual(self.call("GET", "/api/state", Host="evil.example")[0], 403)
        self.assertEqual(self.call("POST", "/api/complaint", body)[0], 403)
        self.assertEqual(self.call("POST", "/api/complaint", body, X_Dispatch_Board="1", Origin="https://evil.example")[0], 403)
        self.assertEqual(store.complaints()[0]["state"], "open")

    def test_bad_input(self):
        for body in ({"machine": "--on", "id": "shop-a-1", "state": "open"}, {"machine": "here", "id": "../x", "state": "open"},
                     {"machine": "here", "id": "shop-a-1", "state": "started"}):
            self.assertEqual(self.call("POST", "/api/complaint", body, X_Dispatch_Board="1")[0], 400)
        self.assertEqual(self.call("GET", "/api/task?machine=here&task=..%2Fx")[0], 400)


if __name__ == "__main__":
    unittest.main()
