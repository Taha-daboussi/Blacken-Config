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
from concurrent.futures import ThreadPoolExecutor

HERE = os.path.dirname(os.path.abspath(__file__))
BIN = os.path.join(HERE, "..", "bin")
sys.path.insert(0, HERE)
import panes
import server
import store
import summary


class Base(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.root)
        self.env = dict(os.environ, HOME=self.root, XDG_DATA_HOME=f"{self.root}/data", XDG_STATE_HOME=f"{self.root}/state",
                        XDG_CONFIG_HOME=f"{self.root}/config", CLAUDE_CONFIG_DIR=f"{self.root}/claude")
        for k in ("HC_TERMINAL_ID", "DISPATCH_TASK_DIR", "DISPATCH_WORKTREE"):
            self.env.pop(k, None)
        old = dict(os.environ)
        self.addCleanup(lambda: (os.environ.clear(), os.environ.update(old), importlib.reload(store), importlib.reload(summary)))
        os.environ.clear()
        os.environ.update(self.env)
        importlib.reload(store)
        importlib.reload(summary)
        store.PROC = f"{self.root}/proc"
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
        self.assertEqual(server.status_of(t, {"status": "blocked"}, False), "waiting")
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


def ask_block(cid, *questions):
    return {"type": "tool_use", "name": "AskUserQuestion", "id": cid, "input": {"questions": list(questions)}}


def one(question, header, options, multi=False, preview=""):
    return {"question": question, "header": header, "multiSelect": multi, "options": [{"label": o, "description": "", "preview": preview} for o in options]}


class AfterAnAnswer(unittest.TestCase):
    def setUp(self):
        old = panes.ask, panes.answer
        self.addCleanup(lambda: (setattr(panes, "ask", old[0]), setattr(panes, "answer", old[1])))
        self.board, self.reads = server.Board(), []
        self.board.state = self.read("waiting")
        self.board.collect = lambda: self.reads.pop(0)()

    def read(self, status):
        task = {"id": "t", "status": status, "waiting": status == "waiting", "wait_msg": "Size?", "pane": True, "terminal": "t1"}
        return {"machines": [{"name": "here", "error": None, "data": {"tasks": [task], "complaints": []}}], "at": time.time(), "errors": []}

    def status(self):
        return self.board.state["machines"][0]["data"]["tasks"][0]["status"]

    def test_the_task_leaves_the_list_at_once(self):
        panes.answer = lambda *a: {"got": "S"}
        self.assertEqual(self.board.reply("here", "t", "q1", [{"pick": [0]}]), {"got": "S"})
        self.assertEqual(self.status(), "working")
        self.assertTrue(self.board.old())

    def test_an_answer_that_arrived_is_no_error_when_the_machine_goes_away(self):
        def answer(*a):
            self.board.state["machines"][0]["data"] = None
            return {"got": "S"}
        panes.answer = answer
        self.assertEqual(self.board.reply("here", "t", "q1", [{"pick": [0]}]), {"got": "S"})

    def test_a_read_from_before_the_answer_is_dropped(self):
        def early():
            self.board.works("here", "t")
            return self.read("waiting")
        self.reads = [early, lambda: self.read("working")]
        self.board.stale = True
        self.board.refresh()
        self.assertEqual((self.status(), self.reads), ("working", []))

    def test_a_task_that_works_again_is_no_error(self):
        panes.ask = lambda *a: {"mode": "busy"}
        self.assertEqual(self.board.ask("here", "t"), {"mode": "busy"})
        self.assertEqual(self.status(), "working")
        self.reads = [lambda: self.read("working")] * 2
        self.assertEqual(self.board.ask("here", "t"), {"mode": "busy"})
        with self.assertRaises(store.StoreError):
            self.board.reply("here", "t", "q1", [{"pick": [0]}])

    def test_a_failed_answer_keeps_the_task_on_the_list(self):
        def fail(*a):
            raise store.StoreError("no")
        panes.answer = fail
        with self.assertRaises(store.StoreError):
            self.board.reply("here", "t", "q1", [{"pick": [0]}])
        self.assertEqual(self.status(), "waiting")


class Talk(Base):
    def talk(self, *entries):
        self.write("claude/sessions/42.json", json.dumps({"sessionId": "s-1"}))
        self.write("claude/projects/-x/s-1.jsonl", "".join(json.dumps(e) + "\n" for e in entries))
        return store.talk("42")

    def test_question_is_open_until_its_result(self):
        ask = {"type": "assistant", "message": {"content": [ask_block("q1", one("Size?", "Size", ["S", "L"]))]}}
        found = self.talk({"type": "assistant", "uuid": "u1", "message": {"content": [{"type": "text", "text": "Hello"}]}}, ask)
        self.assertEqual((found["question"]["id"], found["question"]["answer"], found["said"]), ("q1", None, {"id": "u1", "text": "Hello"}))
        result = {"type": "user", "toolUseResult": {"answers": {"Size?": "L"}}, "message": {"content": [{"type": "tool_result", "tool_use_id": "q1", "content": "x"}]}}
        copy = {"type": "api-request-blob", "message": ask["message"]}
        self.assertEqual(self.talk(ask, result, copy)["question"]["answer"], "L")

    def test_commands_that_did_not_finish(self):
        run = lambda i, command: {"type": "assistant", "message": {"content": [{"type": "tool_use", "id": i, "name": "Bash", "input": {"command": command}}]}}
        done = lambda i: {"type": "user", "message": {"content": [{"type": "tool_result", "tool_use_id": i, "content": "x"}]}}
        self.write("claude/projects/-x/s-1/subagents/agent-1.jsonl", "".join(json.dumps({**e, "isSidechain": True}) + "\n" for e in (run("c", "make c"), run("d", "make d"), done("c"))))
        self.talk(run("a", "make a"), done("a"), run("b", "make b"), {**run("e", "make e"), "type": "api-request-blob"})
        self.assertEqual(store.pending("42"), [{"id": "b", "command": "make b"}, {"id": "d", "command": "make d"}])

    def test_chat_has_only_what_a_person_and_the_agent_wrote(self):
        human = {"kind": "human"}
        user = lambda i, content, **more: {"type": "user", "uuid": i, "message": {"content": content}, **more}
        queued = lambda i, origin, mode="prompt": {"type": "attachment", "uuid": i, "attachment": {"type": "queued_command", "commandMode": mode, "origin": origin, "prompt": [{"type": "text", "text": i}]}}
        say = {"type": "assistant", "uuid": "a1", "timestamp": "T", "message": {"content": [{"type": "text", "text": "Done"}]}}
        self.talk(user("u1", "ship it", origin=human), user("u2", [{"type": "text", "text": "look"}, {"type": "image"}]), say,
                  {"type": "assistant", "uuid": "a2", "message": {"content": [{"type": "tool_use", "id": "x", "name": "Bash", "input": {}}]}}, {**say, "uuid": "a3", "isSidechain": True},
                  user("u3", [{"type": "tool_result", "tool_use_id": "x", "content": "x"}]), user("u4", "hook", isMeta=True), user("u5", "sum", isCompactSummary=True),
                  user("u6", "<command-name>/clear</command-name>"), user("u7", "note", origin={"kind": "task-notification"}),
                  queued("q1", human), queued("q2", {"kind": "task-notification"}, "task-notification"), queued("q3", {"kind": "task-notification"}))
        self.assertEqual([(m["id"], m["who"], m["text"]) for m in store.chat("42")["messages"]],
                         [("u1", "you", "ship it"), ("u2", "you", "look"), ("a1", "agent", "Done"), ("q1", "you", "q1")])

    def test_chat_tells_how_many_helper_agents_a_finished_turn_waits_for(self):
        user = {"type": "user", "uuid": "u1", "message": {"content": "go"}}
        end = {"type": "system", "subtype": "turn_duration"}
        for entries, helpers in (([user, {**end, "pendingBackgroundAgentCount": 2}], 2), ([user, end], 0), ([user], 0),
                                 ([user, {**end, "pendingBackgroundAgentCount": 2}, user], 0),
                                 ([user, {**end, "pendingBackgroundAgentCount": 2}, {**user, "isSidechain": True}], 2)):
            self.talk(*entries)
            self.assertEqual(store.chat("42")["helpers"], helpers)

    def test_chat_tells_the_steps_after_the_last_message(self):
        use = lambda name, **given: {"type": "tool_use", "id": name, "name": name, "input": given}
        agent = lambda *content: {"type": "assistant", "uuid": "a", "message": {"content": list(content)}}
        text = {"type": "text", "text": "Now I test it"}
        self.talk(agent(use("Bash", command="old")), agent(text, use("Bash", command="make test", description="Run the tests")),
                  agent(use("Edit", file_path="/x/y/cart.js")), agent(use("Read", file_path="C:\\x\\shop.py")), agent(use("mcp__docs__read_page", query="a\nb")), agent(use("Bash", command="curl -H token", description="x" * 500)))
        got = store.chat("42")
        self.assertEqual((got["steps"], got["count"]), (["Edit cart.js", "Read shop.py", "read page a b", "x" * store.STEP_LIMIT], 5))
        self.talk(agent(use("Bash", command="curl -H token")), agent(use("WebFetch", url="https://x.example/?key=1")))
        self.assertEqual(store.chat("42")["steps"], ["Run a command", "WebFetch"])
        self.talk(agent(use("Bash", command="old")), agent(text))
        self.assertEqual((store.chat("42")["steps"], store.chat("42")["count"]), ([], 0))

    def test_the_chat_comes_from_the_settings_folder_of_the_agent(self):
        store.HOME = f"{self.root}/home"
        for folder, text in (("claude", "board"), ("own", "own"), ("home/.claude", "default")):
            self.write(f"{folder}/sessions/77.json", json.dumps({"sessionId": "s-7"}))
            self.write(f"{folder}/projects/-x/s-7.jsonl", json.dumps({"type": "user", "uuid": "u", "message": {"content": text}}) + "\n")
        said = lambda: store.chat("77")["messages"][0]["text"]
        self.assertEqual(said(), "board")
        self.write("proc/77/environ", f"A=1\0CLAUDE_CONFIG_DIR={self.root}/own\0B=2\0")
        self.assertEqual(said(), "own")
        self.write("proc/77/environ", "A=1\0")
        self.assertEqual(said(), "default")

    def test_a_new_thread_has_no_messages(self):
        self.write("claude/sessions/43.json", json.dumps({"sessionId": "s-2"}))
        self.assertEqual(store.chat("43"), {"messages": [], "helpers": 0, "steps": [], "count": 0})
        with self.assertRaisesRegex(store.StoreError, "no messages yet"):
            store.talk("43")

    def test_unknown_process(self):
        for pid in ("7", "../42"):
            self.assertIn("error", store.chats([pid])[pid])
            for read in (store.talk, store.pending, store.chat):
                with self.assertRaises(store.StoreError):
                    read(pid)


class FakePane:
    def __init__(self, *questions, kind="question", state="blocked", began=False):
        self.questions, self.kind, self.state = questions, kind, state
        self.at, self.cursor, self.on, self.got, self.sent = 0, 1, set(), {}, []
        self.began = began

    def talk(self, pid, what="talk"):
        answer = "\n".join(self.got.values()) if self.state != "blocked" else None
        qs = [{"question": q["question"], "header": q["header"], "multi": q["multiSelect"], "options": q["options"]} for q in self.questions]
        return {"question": {"id": "q1", "answer": answer, "questions": qs}, "said": {"id": "u1", "text": "Which one?"}}

    def view(self):
        if self.at == len(self.questions):
            return "❯ 1. Submit answers\n  2. Cancel"
        q = self.questions[self.at]
        box = lambda i: ("[✔] " if i in self.on else "[ ] ") if q["multiSelect"] else ""
        rows = [f"{'❯' if self.cursor == i else ' '} {i}. {box(i)}{o}" for i, o in enumerate([o["label"] for o in q["options"]] + ["Type something."], 1)]
        return "\n".join([f" {'☒' if self.began else '☐'} {q['header']}", *rows])

    def next(self, value):
        self.got[self.questions[self.at]["question"]] = value
        self.at, self.cursor, self.on = self.at + 1, 1, set()
        if len(self.questions) == 1 and not self.questions[0]["multiSelect"]:
            self.state = "done"

    def hc(self, *args):
        self.sent.append(args)
        if args[0] == "get":
            return json.dumps({"state": "live", "foreground": {"pid": 42}, "status": {"state": self.state, "kind": self.kind, "msg": "trust this folder"}})
        if args[0] == "read":
            return json.dumps({"text": self.view()})
        if args[0] == "send" and self.state == "blocked":
            self.next(args[-1])
        elif args[0] == "keys" and self.state == "blocked":
            self.key(args[2])
        return "{}"

    def key(self, key):
        if self.at == len(self.questions):
            self.state = "done" if key == "enter" else self.state
            return
        q = self.questions[self.at]
        labels = [o["label"] for o in q["options"]]
        if key.isdigit():
            self.cursor = int(key)
            if q["multiSelect"]:
                self.on ^= {int(key)}
            elif int(key) <= len(labels) and not q["options"][0]["preview"]:
                self.next(labels[int(key) - 1])
        elif key == "right":
            self.next(", ".join(labels[i - 1] for i in sorted(self.on)))
        elif key == "enter":
            self.next(labels[self.cursor - 1])


class Answers(unittest.TestCase):
    def setUp(self):
        old = panes.hc, panes.STEP, panes.CONFIRM
        self.addCleanup(lambda: (setattr(panes, "hc", old[0]), setattr(panes, "STEP", old[1]), setattr(panes, "CONFIRM", old[2])))
        panes.STEP = panes.CONFIRM = 0.1

    def answer(self, pane, answers, seen="q1"):
        panes.hc = pane.hc
        return panes.answer("t1", pane.talk, seen, answers)["got"]

    def typed(self, pane):
        return [c for c in pane.sent if c[0] in ("keys", "send")]

    def test_each_kind_of_question(self):
        size, extras = one("Size?", "Size", ["S", "L"]), one("Extras?", "Extras", ["Milk", "Sugar", "Ice"], multi=True)
        self.assertEqual(self.answer(FakePane(size), [{"pick": [1]}]), "L")
        self.assertEqual(self.answer(FakePane(size), [{"text": " --force\nM "}]), "--force\nM")
        self.assertEqual(self.answer(FakePane(size, extras), [{"text": "M"}, {"pick": [2, 0]}]), "M\nMilk, Ice")
        self.assertEqual(self.answer(FakePane(one("Look?", "Look", ["Wide", "Slim"], preview="###")), [{"pick": [1]}]), "Slim")

    def test_a_pane_without_a_menu_gets_the_text(self):
        pane = FakePane(one("Size?", "Size", ["S"]), state="done")
        self.assertEqual(self.answer(pane, [{"text": "Yes"}], "u1"), "Yes")
        self.assertEqual(self.typed(pane), [("send", "t1", "--", "Yes")])

    def test_nothing_is_typed_when_the_answer_does_not_fit(self):
        size, extras = one("Size?", "Size", ["S", "L"]), one("Extras?", "Extras", ["Milk"], multi=True)
        for pane, answers, seen in (
                (FakePane(size), [{"pick": [0]}], "old"), (FakePane(size), [{"pick": [2]}], "q1"), (FakePane(size), [{"pick": [0, 1]}], "q1"),
                (FakePane(size), [{"pick": [True]}], "q1"), (FakePane(size), [], "q1"), (FakePane(size), [{"text": "a\x1b[201~"}], "q1"),
                (FakePane(size), [{"text": " "}], "q1"), (FakePane(extras), [{"text": "Tea"}], "q1"),
                (FakePane(size, kind="permission"), [{"pick": [0]}], "q1"), (FakePane(size, state="working"), [{"pick": [0]}], "q1")):
            with self.subTest(answers=answers, seen=seen, state=pane.state, kind=pane.kind), self.assertRaises(store.StoreError):
                self.answer(pane, answers, seen)
            self.assertEqual(self.typed(pane), [])

    def test_a_half_answered_pane_is_left_alone(self):
        pane = FakePane(one("Size?", "Size", ["S", "L"]), began=True)
        with self.assertRaises(store.StoreError):
            self.answer(pane, [{"pick": [1]}])
        self.assertEqual(self.typed(pane), [("keys", "t1", "ctrl+end")])


LINE, CUT = "─" * 40, "╌" * 40
END = " Do you want to proceed?\n ❯ 1. Yes\n   2. Yes, and don't ask again for\n      make commands\n   3. No\n"
KEYS = " tab to amend · esc to cancel\n──────── Demo ─"
WHY = f"{CUT}\n\n Rule Bash(make:*) says to\n ask.\n /permissions to update rules\n\n"
WHOLE = f"● Demo\n  1. Yes\n  2. No\n{LINE}\n Bash command · from the finder agent      ctrl+x r\n Build the shop\n\n{CUT}\n make shop --with-a-long-name\n  --fast\n{WHY}{END}\n{KEYS}"
SHORT = f" │ echo two\n │ make shop\n │  --fast\n{WHY}{END} ↑ 90 more lines\n{KEYS}"


class PermitPane:
    def __init__(self, view, *commands, stuck=False, up=False):
        self.view, self.commands, self.stuck, self.up, self.sent = view, commands, stuck, up, []

    def talk(self, pid, what="talk"):
        return [{"id": f"c{i}", "command": c} for i, c in enumerate(self.commands)] if what == "pending" else {"question": None, "said": {"id": "u1", "text": "x"}}

    def hc(self, *args):
        if args[0] == "get":
            return json.dumps({"state": "live", "foreground": {"pid": 42}, "status": {"state": "blocked", "kind": "permission", "msg": "permission prompt"} if self.view else {"state": "working"}})
        if args[0] == "read":
            return json.dumps({"text": " │ echo one Waiting for your answer (ctrl+end) ↓" if self.up else self.view})
        self.sent.append(args[2])
        if args[2] == "ctrl+end":
            self.up = False
        elif not self.stuck:
            self.view = ""
        return "{}"


class Permits(unittest.TestCase):
    setUp = Answers.setUp

    def ask(self, pane):
        panes.hc = pane.hc
        return panes.ask("t1", pane.talk)

    def test_the_question_is_read_from_the_pane(self):
        got = self.ask(PermitPane(WHOLE))
        self.assertEqual((got["mode"], got["head"], got["reason"], got["cut"]), ("permit", "Bash command · from the finder agent\nBuild the shop", "Rule Bash(make:*) says to ask.", False))
        self.assertEqual(got["body"], "make shop --with-a-long-name\n --fast")
        self.assertEqual(got["questions"][0]["question"], "Do you want to proceed?")
        self.assertEqual([o["label"] for o in got["questions"][0]["options"]], ["Yes", "Yes, and don't ask again for make commands", "No"])

    def test_the_full_command_comes_from_the_conversation(self):
        full = "echo one\necho two\nmake shop --fast"
        pane = PermitPane(SHORT, "make other", full, up=True)
        got = self.ask(pane)
        self.assertEqual((got["body"], got["cut"], pane.sent), (full, False, ["ctrl+end"]))
        for commands in ((), ("make other",), (full, "rm x\n" + full)):
            got = self.ask(PermitPane(SHORT, *commands))
            self.assertEqual((got["body"], got["cut"]), ("echo two\nmake shop\n --fast", True))

    def test_one_key_answers(self):
        for pick, key, label in ((0, "1", "Yes"), (2, "3", "No")):
            pane = PermitPane(WHOLE)
            self.assertEqual(panes.answer("t1", pane.talk, self.ask(pane)["id"], [{"pick": [pick]}]), {"got": label})
            self.assertEqual(pane.sent, [key])

    def test_no_key_when_the_answer_does_not_fit(self):
        same = self.ask(PermitPane(WHOLE))["id"]
        for view, answers in ((WHOLE.replace("shop", "live"), [{"pick": [0]}]), (WHOLE, [{"pick": [3]}]), (WHOLE, [{"pick": [0, 1]}]), (WHOLE, [{"text": "Yes"}]), (WHOLE, []), ("", [{"pick": [0]}])):
            pane = PermitPane(view)
            panes.hc = pane.hc
            with self.subTest(answers=answers), self.assertRaises(store.StoreError):
                panes.answer("t1", pane.talk, same, answers)
            self.assertEqual(pane.sent, [])

    def test_a_pane_that_does_not_take_the_key_is_an_error(self):
        pane = PermitPane(WHOLE, stuck=True)
        with self.assertRaises(store.StoreError):
            panes.answer("t1", pane.talk, self.ask(pane)["id"], [{"pick": [0]}])

    def test_other_dialogs_stay_in_the_pane(self):
        for view in (" Trust this folder?\n ❯ No, exit\n   Yes, I trust this folder\n esc to cancel", WHOLE.replace("❯", " "), WHOLE.replace("esc to cancel", "")):
            got = self.ask(PermitPane(view))
            self.assertEqual((got["mode"], got["why"], got["screen"]), ("pane", "permission prompt", view))


class MainPane:
    def __init__(self, state="idle", where="shop / Main", program="claude", slow=False):
        self.state, self.where, self.program, self.slow, self.sent = state, where, program, slow, []

    def hc(self, *args):
        if args[0] == "get":
            return json.dumps({"state": "live", "labels": {"where": self.where}, "foreground": {"pid": 42, "name": self.program}, "status": {"state": self.state}})
        if self.slow:
            raise subprocess.TimeoutExpired("hc", 1)
        self.sent.append(args)
        return "{}"


class Mains(unittest.TestCase):
    setUp = Answers.setUp

    def say(self, pane, text="  ship it\nplease "):
        panes.hc = pane.hc
        return panes.say("t1", text)

    def test_a_message_goes_to_the_main_pane(self):
        for state in ("idle", "working", "done"):
            pane = MainPane(state)
            self.assertEqual(self.say(pane), {"got": "ship it\nplease"})
            self.assertEqual(pane.sent, [("send", "t1", "--", "ship it\nplease")])

    def test_a_message_that_must_not_go(self):
        for pane, why in ((MainPane("blocked"), "asks a question"), (MainPane(where="shop / UI Bugs"), "new name"),
                          (MainPane(program="zsh"), "No agent runs"), (MainPane(slow=True), "in time")):
            with self.assertRaisesRegex(store.StoreError, why):
                self.say(pane)
            self.assertEqual(pane.sent, [])
        for text in ("", "  ", "a\x1b[A"):
            pane = MainPane()
            with self.assertRaises(store.StoreError):
                self.say(pane, text)
            self.assertEqual(pane.sent, [])

    def test_only_main_tabs_with_an_agent_are_listed(self):
        pane = {"status": "blocked", "where": "shop / Main", "agent": "claude-code"}
        live = {("here", "t1"): pane, ("here", "t2"): {**pane, "agent": None}, ("here", "t3"): {**pane, "where": "shop / Setup"},
                ("here", "t4"): {**pane, "where": None}, ("far", "t1"): pane}
        got = server.main_threads("here", live)
        self.assertEqual([(m["id"], m["repo"], m["status"]) for m in got], [("main-t1", "shop", "waiting")])


class Talks(unittest.TestCase):
    def setUp(self):
        old = server.run_store, panes.main_pane, server.CHAT_FRESH
        self.addCleanup(lambda: (setattr(server, "run_store", old[0]), setattr(panes, "main_pane", old[1]), setattr(server, "CHAT_FRESH", old[2])))
        self.said, self.steps, self.reads, self.broken, self.gate = {"1": "hi", "2": "yo"}, {}, [], {}, threading.Event()
        self.gate.set()
        panes.main_pane = self.main_pane
        server.run_store = self.run_store
        self.board = server.Board()
        self.addCleanup(self.finish)
        mains = [{"name": m, "error": None, "data": {"tasks": [], "mains": [{"id": f"main-t{p}", "terminal": f"t{p}", "machine": m, "status": "idle"}]}}
                 for m, p in (("here", 1), ("far", 2))]
        self.board.state = {"machines": mains, "at": time.time() + 999, "errors": []}

    def finish(self):
        self.gate.set()
        while self.board.hearing:
            time.sleep(0.01)

    def main_pane(self, address):
        if address in self.broken:
            raise store.StoreError(self.broken[address])
        return "working", address[-1]

    def run_store(self, machine, what, *pids):
        self.reads.append((machine, what, *pids))
        if machine == "far":
            self.gate.wait(5)
        if machine in self.broken:
            raise store.StoreError(self.broken[machine])
        return {p: {"messages": [{"id": p, "who": "you", "text": self.said[p]}], "steps": self.steps.get(p, [])} for p in pids}

    def until(self, test):
        end = time.monotonic() + 5
        while not test(self.board.talks()):
            self.assertLess(time.monotonic(), end, self.board.talks())
            time.sleep(0.01)
        return self.board.talks()

    def text(self, out, key):
        return [m["text"] for m in out["chats"].get(key, {}).get("messages", [])]

    def test_a_slow_machine_does_not_hold_the_page_or_the_other_chats(self):
        self.gate.clear()
        start = time.monotonic()
        self.board.talks()
        self.assertLess(time.monotonic() - start, 0.5)
        out = self.until(lambda o: self.text(o, "here/main-t1") == ["hi"])
        self.assertNotIn("far/main-t2", out["chats"])
        self.board.hearing["far"] -= 20
        self.assertEqual(self.board.talks()["late"], {"far": 20})
        self.gate.set()
        out = self.until(lambda o: self.text(o, "far/main-t2") == ["yo"])
        self.assertEqual(out["chats"]["far/main-t2"]["status"], "working")
        self.assertEqual(len([r for r in self.reads if r[0] == "far"]), 1)

    def test_the_page_gets_the_chats_again_only_after_a_change(self):
        server.CHAT_FRESH = 0
        out = self.until(lambda o: len(o["chats"]) == 2)
        self.assertNotIn("chats", self.board.talks(out["version"]))
        self.said["1"] = "new"
        self.until(lambda o: self.text(o, "here/main-t1") == ["new"])
        self.assertEqual(list(self.board.talks(out["version"])["chats"]), ["here/main-t1"])

    def test_a_new_step_does_not_send_the_messages_again(self):
        server.CHAT_FRESH = 0
        out = self.until(lambda o: len(o["chats"]) == 2)
        self.steps["1"] = ["Run the tests"]
        self.until(lambda o: o["chats"]["here/main-t1"]["steps"])
        got = self.board.talks(out["version"])["chats"]
        self.assertEqual((list(got), got["here/main-t1"]["steps"]), (["here/main-t1"], ["Run the tests"]))
        self.assertNotIn("messages", got["here/main-t1"])

    def test_a_page_that_follows_gets_a_change_at_once(self):
        old = server.FOLLOW
        self.addCleanup(setattr, server, "FOLLOW", old)
        out = self.until(lambda o: len(o["chats"]) == 2)
        self.finish()
        threading.Timer(0.5, self.said.update, [{"1": "new"}]).start()
        start = time.monotonic()
        got = self.board.follow(out["version"], 0.1)
        self.assertEqual(self.text(got, "here/main-t1"), ["new"])
        self.assertLess(time.monotonic() - start, 3)
        server.FOLLOW = 0.3
        self.assertNotIn("chats", self.board.follow(got["version"], 0.1))

    def test_a_failed_read_shows_why_and_keeps_the_messages(self):
        server.CHAT_FRESH = 0
        self.until(lambda o: len(o["chats"]) == 2)
        self.broken = {"t1": "This main thread is closed.", "far": "no route"}
        out = self.until(lambda o: all(c["error"] for c in o["chats"].values()))
        self.assertEqual({k: c["error"] for k, c in out["chats"].items()}, {"here/main-t1": "This main thread is closed.", "far/main-t2": "no route"})
        self.assertEqual((self.text(out, "here/main-t1"), self.text(out, "far/main-t2")), (["hi"], ["yo"]))
        self.broken = {}
        self.until(lambda o: not any(c["error"] for c in o["chats"].values()))

    def test_a_sent_message_is_read_without_the_wait(self):
        server.CHAT_FRESH = 60
        self.until(lambda o: len(o["chats"]) == 2)
        old = panes.say
        self.addCleanup(setattr, panes, "say", old)
        panes.say = lambda address, text: self.said.update({"1": text}) or {"got": text}
        self.board.say("here", "main-t1", "ship it")
        self.until(lambda o: self.text(o, "here/main-t1") == ["ship it"])
        self.assertEqual([r[0] for r in self.reads].count("far"), 1)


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

    def test_a_phone_can_add_the_board_to_its_home_screen(self):
        app = json.loads(self.call("GET", "/manifest.json")[1])
        self.assertEqual((app["display"], app["start_url"]), ("standalone", "/"))
        c = http.client.HTTPConnection("127.0.0.1", self.port)
        self.addCleanup(c.close)
        c.request("GET", app["icons"][0]["src"])
        r = c.getresponse()
        self.assertTrue(r.read().startswith(b"\x89PNG"))
        self.assertIn("image/png", r.getheader("Content-Type"))
        self.assertEqual(self.call("GET", "/server.py")[0], 404)

    def test_other_sites_cannot_read_or_write(self):
        body = {"machine": "here", "id": "shop-a-1", "state": "tonight"}
        self.assertEqual(self.call("GET", "/api/state", Host="evil.example")[0], 403)
        self.assertEqual(self.call("POST", "/api/complaint", body)[0], 403)
        self.assertEqual(self.call("POST", "/api/complaint", body, X_Dispatch_Board="1", Origin="https://evil.example")[0], 403)
        self.assertEqual(store.complaints()[0]["state"], "open")

    def test_with_a_public_name_only_the_owner_gets_an_answer(self):
        self.srv.RequestHandlerClass = server.handler(server.Board(), self.port, "board.example", "me@example")
        self.assertEqual(self.call("GET", "/", Host="board.example", Tailscale_User_Login="me@example")[0], 200)
        body = {"machine": "here", "task": "main-t1", "text": "hi"}
        for headers in ({"Host": "board.example"}, {"Host": "board.example", "Tailscale_User_Login": "other@example"},
                        {"Host": f"127.0.0.1:{self.port}", "Tailscale_User_Login": "me@example"}, {}):
            for path in ("/", "/api/state", "/api/chats", "/api/chats?seen=0&follow=chat"):
                self.assertEqual(self.call("GET", path, **headers)[0], 403)
            self.assertEqual(self.call("POST", "/api/say", body, X_Dispatch_Board="1", **headers)[0], 403)
        self.assertEqual(self.call("POST", "/api/say", body, X_Dispatch_Board="1", Host="board.example",
                                   Tailscale_User_Login="me@example", Origin="https://evil.example")[0], 403)

    def test_a_public_name_without_a_user_does_not_start(self):
        for name, user in (("board.example", None), (None, "me@example"), ("board.example", "")):
            with self.assertRaises(ValueError):
                server.serve(0, name, user)

    def test_a_summary_can_come_from_another_machine(self):
        path = self.write("fake/hc", '#!/bin/sh\necho "$@"\n')
        os.chmod(path, 0o755)
        os.environ.update(PATH=f"{self.root}/fake:{self.env['PATH']}", DISPATCH_SUMMARY_ON="laptop")
        importlib.reload(summary)
        self.assertTrue(summary.run("text").startswith("exec -i --timeout 85 --on laptop claude -p --model"))

    def test_bad_input(self):
        for body in ({"machine": "--on", "id": "shop-a-1", "state": "open"}, {"machine": "here", "id": "../x", "state": "open"},
                     {"machine": "here", "id": "shop-a-1", "state": "started"}):
            self.assertEqual(self.call("POST", "/api/complaint", body, X_Dispatch_Board="1")[0], 400)
        self.assertEqual(self.call("GET", "/api/task?machine=here&task=..%2Fx")[0], 400)
        self.assertEqual(self.call("GET", "/api/ask?machine=here&task=..%2Fx")[0], 400)

    def claude(self, script):
        path = self.write("fake/claude", f"#!/bin/sh\necho run >> {self.root}/runs\n{script}\n")
        os.chmod(path, 0o755)
        os.environ["PATH"] = f"{self.root}/fake:{self.env['PATH']}"

    def runs(self):
        return len((store.read_text(f"{self.root}/runs") or "").splitlines())

    def short(self, **other):
        code, body = self.call("POST", "/api/summary", {"machine": "here", "task": "shop-a", "note": "handoff.md", **other}, X_Dispatch_Board="1")
        return code, json.loads(body)

    def test_a_summary_is_written_once_for_each_text_of_a_note(self):
        self.claude("cat; env | grep -E '^(HC_|CLAUDECODE)'; echo \"$@\"")
        os.environ.update(HC_TERMINAL_ID="t1", CLAUDECODE="1")
        self.write("data/dispatch/shop-a/handoff.md", "first text")
        with ThreadPoolExecutor(3) as pool:
            code, body = list(pool.map(lambda _: self.short(), range(3)))[0]
        self.assertEqual((code, self.runs()), (200, 1))
        self.assertTrue(body["short"].startswith("<note>\nfirst text\n</note>-p --model"), body)
        self.assertIn("--tools  --restricted --strict-mcp-config", body["short"])
        note, = json.loads(self.call("GET", "/api/task?machine=here&task=shop-a")[1])["notes"]
        self.assertEqual(note["short"], body["short"])
        self.write("data/dispatch/shop-a/handoff.md", "second text")
        note, = json.loads(self.call("GET", "/api/task?machine=here&task=shop-a")[1])["notes"]
        self.assertIsNone(note["short"])
        self.assertIn("second text", self.short()[1]["short"])
        self.assertEqual(self.runs(), 2)

    def test_notes_of_live_tasks_get_a_summary_without_a_click(self):
        self.claude("echo Good.")
        old = time.time() - 60
        for name, text in (("handoff.md", "a" * 600), ("plan.md", "b" * 600), ("task.md", "tiny")):
            os.utime(self.write(f"data/dispatch/shop-a/{name}", text), (old, old))
        self.write("data/dispatch/shop-a/report.md", "c" * 600)
        self.task("shop-a", (100, 1, "intake", 0))
        board = server.Board()

        def rounds(status, count=1):
            for _ in range(count):
                snap = store.snapshot()
                snap["tasks"][0]["status"] = status
                board.files = {("here", "shop-a"): snap["tasks"][0].pop("files")}
                board.state = {"machines": [{"name": "here", "data": snap}], "at": time.time(), "errors": []}
                for job in board.new_notes():
                    board.build(job)
            return self.runs()
        self.assertEqual(rounds("done"), 0)
        self.assertEqual(rounds("working", 2), 2)
        self.assertEqual({n["name"]: n["short"] for n in board.detail("here", "shop-a")["notes"]},
                         {"handoff.md": "Good.", "plan.md": "Good.", "task.md": None, "report.md": None})
        self.claude("echo 'usage limit reached'; exit 1")
        os.utime(self.write("data/dispatch/shop-a/handoff.md", "d" * 600), (old + 5, old + 5))
        self.assertEqual(rounds("waiting", 2), 3)
        self.assertEqual(board.failed[("here", "shop-a")][1], "usage limit reached")
        board.failed[("here", "shop-a")] = (0, "")
        self.claude("echo Good.")
        self.assertEqual((rounds("idle"), board.failed), (4, {}))

    def test_a_task_gets_a_new_stamp_when_its_notes_or_steps_change(self):
        board = server.Board()
        self.addCleanup(setattr, server, "remote_machines", server.remote_machines)
        self.addCleanup(setattr, server, "terminals", server.terminals)
        server.remote_machines, server.terminals = list, dict
        stamp = lambda: board.collect()["machines"][0]["data"]["tasks"][0]["stamp"]
        self.task("shop-a", (100, 1, "intake", 0))
        note = self.write("data/dispatch/shop-a/plan.md", "a")
        seen = [stamp()]
        self.assertEqual(stamp(), seen[0])
        os.utime(note, (5, 5))
        seen.append(stamp())
        board.built[("here", "shop-a", "plan.md")] = 5
        seen.append(stamp())
        self.task("shop-a", (100, 1, "intake", 0), (200, 2, "plan", 0))
        seen.append(stamp())
        self.assertEqual(len(set(seen)), 4)

    def test_a_failed_summary_shows_why_and_is_not_saved(self):
        self.write("data/dispatch/shop-a/handoff.md", "text")
        self.claude("echo 'usage limit reached'; exit 1")
        self.assertEqual(self.short(), (502, {"error": "usage limit reached"}))
        self.claude("exit 0")
        self.assertEqual(self.short()[0], 502)
        self.claude("echo Good.")
        self.assertEqual(self.short(), (200, {"short": "Good."}))

    def test_a_summary_needs_a_real_note_and_the_header(self):
        self.claude("echo Good.")
        self.assertEqual(self.call("POST", "/api/summary", {"machine": "here", "task": "shop-a", "note": "handoff.md"})[0], 403)
        for other in ({"note": "steps.tsv"}, {"note": "../x"}, {"task": "../x"}, {"machine": "none"}):
            self.assertEqual(self.short(**other)[0], 400)
        self.assertEqual(self.short()[0], 502)
        self.assertEqual(self.runs(), 0)

    def test_an_answer_goes_only_to_a_task_that_waits(self):
        body = {"machine": "here", "task": "shop-a", "id": "q1", "answers": [{"pick": [0]}]}
        self.assertEqual(self.call("POST", "/api/answer", body)[0], 403)
        self.assertEqual(self.call("POST", "/api/answer", {**body, "answers": 3}, X_Dispatch_Board="1")[0], 400)
        for task in ("shop-a", "shop-none"):
            self.assertEqual(self.call("POST", "/api/answer", {**body, "task": task}, X_Dispatch_Board="1")[0], 502)


if __name__ == "__main__":
    unittest.main()
