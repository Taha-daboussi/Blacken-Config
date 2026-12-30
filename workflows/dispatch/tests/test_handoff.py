import json
import os
from pathlib import Path
import subprocess
import tempfile
import time
import unittest

ROOT = Path(__file__).resolve().parents[1]
HOOK = ROOT / "bin/dispatch-handoff"
INSTALL = ROOT / "install.sh"
NOTES = "# Handoff: X-1\n\n## Decisions\n\n- keep the limit at 3 (source: user)\n\n## Facts\n\n- [guess] the feed is slow\n\n## Log\n\n- Step 2 plan: done\n"


def stamp(seconds):
    return time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime(time.time() + seconds))


def typed(uuid, seconds, kind="human"):
    return {"type": "user", "uuid": uuid, "timestamp": stamp(seconds), "origin": {"kind": kind}, "message": {"role": "user", "content": "hello"}}


def answered(uuid, seconds):
    return {"type": "user", "uuid": uuid, "timestamp": stamp(seconds), "toolUseResult": {"answers": {"Which?": "A"}}, "message": {"role": "user", "content": []}}


def queued(uuid, seconds, kind="human"):
    return {"type": "attachment", "uuid": uuid, "timestamp": stamp(seconds), "attachment": {"type": "queued_command", "prompt": "hello", "origin": {"kind": kind}}}


class Handoff(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name)
        self.task = self.home / ".local/share/dispatch/app-x-1"
        self.task.mkdir(parents=True)
        self.log = self.home / "chats/5f0c.jsonl"
        self.log.parent.mkdir()
        self.write_log()
        self.env = {k: v for k, v in os.environ.items() if not k.startswith(("DISPATCH_", "XDG_", "CLAUDE_"))}
        self.env["HOME"] = str(self.home)

    def write_log(self, *rows):
        self.log.write_text("".join(json.dumps(row, separators=(",", ":")) + "\n" for row in rows))

    def hook(self, source="compact", task=True, **event):
        env = {**self.env, "DISPATCH_TASK_DIR": str(self.task)} if task else self.env
        event = {"source": source, "transcript_path": str(self.log), "cwd": str(self.home), **event}
        result = subprocess.run([str(HOOK)], input=json.dumps(event), env=env, capture_output=True, text=True, timeout=20)
        self.assertEqual((result.returncode, result.stderr), (0, ""))
        return result.stdout

    def repo(self, switch):
        repo = self.home / "app"
        project = self.home / ".config/dispatch/app"
        project.mkdir(parents=True)
        (project / "BLACKFILE.md").write_text("- Remote: `example.com/team/app`\n")
        (project / "local.md").write_text("- Main checkout: `~/app`\n" + switch)
        subprocess.run(["git", "init", "-q", repo], check=True)
        subprocess.run(["git", "-C", repo, "remote", "add", "origin", "https://example.com/team/app.git"], check=True)
        return repo

    def test_start_records_the_chat_log_once_and_prints_nothing(self):
        self.assertEqual(self.hook("startup") + self.hook("resume"), "")
        self.assertEqual((self.task / "transcripts.txt").read_text(), f"{self.log}\n")

    def test_compaction_gives_the_notes_and_the_last_step(self):
        (self.task / "handoff.md").write_text(NOTES)
        (self.task / "steps.tsv").write_text("2026-12-30\t2\tplan\t1\n")
        out = self.hook()
        self.assertIn("keep the limit at 3", out)
        self.assertIn("Last step: 2/10 plan (waiting for the user)", out)
        self.assertNotIn("The notes are behind", out)

    def test_task_with_no_notes_is_told_to_start_them(self):
        self.assertIn("Start it now from the template of the dispatch skill", self.hook())

    def test_resumed_pane_is_found_by_its_chat_log(self):
        (self.task / "handoff.md").write_text(NOTES)
        self.hook("startup")
        self.assertIn("keep the limit at 3", self.hook(task=False))

    def test_only_later_messages_and_answers_of_the_user_make_the_notes_behind(self):
        (self.task / "handoff.md").write_text(NOTES)
        before = [typed("a", -60), answered("b", -60), typed("c", 60, "task-notification")]
        self.write_log(*before)
        self.assertNotIn("The notes are behind", self.hook())
        self.write_log(*before, typed("d", 60), typed("d", 60), answered("e", 60))
        out = self.hook()
        self.assertIn("The notes are behind", out)
        self.assertIn("wrote or answered 2 time(s)", out)

    def test_a_message_typed_while_the_agent_works_makes_the_notes_behind(self):
        (self.task / "handoff.md").write_text(NOTES)
        before = [queued("a", -60), queued("b", 60, "task-notification"), queued("c", 60, "peer")]
        self.write_log(*before)
        self.assertNotIn("The notes are behind", self.hook())
        self.write_log(*before, queued("d", 60), typed("e", 60))
        self.assertIn("wrote or answered 2 time(s)", self.hook())

    def test_sub_agent_gets_nothing(self):
        (self.task / "handoff.md").write_text(NOTES)
        self.assertEqual(self.hook(agent_id="a1"), "")

    def test_long_notes_stay_under_the_limit_and_keep_the_decisions(self):
        (self.task / "handoff.md").write_text(NOTES + "- Step 5 build: a long line of the log\n" * 600)
        self.write_log(typed("a", 60))
        out = self.hook()
        self.assertLess(len(out), 10000)
        self.assertIn("lines are missing here", out)
        self.assertIn("The notes are behind", out)
        self.assertIn("keep the limit at 3", out)

    def test_chat_outside_dispatch_gets_notes_only_with_the_switch(self):
        repo = self.repo("")
        self.assertEqual(self.hook(task=False, cwd=str(repo)), "")
        self.assertFalse((self.home / ".local/share/dispatch-chats").exists())

    def test_chat_outside_dispatch_with_the_switch(self):
        repo = self.repo("- Chat notes: on\n")
        self.assertEqual(self.hook("startup", task=False, cwd=str(repo)), "")
        self.assertEqual(self.hook(task=False, cwd=str(self.home)), "")
        notes = self.home / ".local/share/dispatch-chats/app-5f0c/handoff.md"
        out = self.hook(task=False, cwd=str(repo))
        self.assertIn(f"There is no {notes} yet. Start it now", out)
        self.assertIn("`## Decisions`", out)
        notes.write_text(NOTES)
        self.write_log(typed("a", 60))
        out = self.hook(task=False, cwd=str(repo))
        self.assertIn("keep the limit at 3", out)
        self.assertIn("wrote or answered 1 time(s)", out)

    def test_installer_writes_a_hook_path_that_exists(self):
        stubs = self.home / "stubs"
        stubs.mkdir()
        for name in ("claude", "tmux"):
            (stubs / name).write_text("#!/bin/sh\n")
            (stubs / name).chmod(0o755)
        env = {**self.env, "PATH": f"{stubs}:{self.env['PATH']}"}
        for bin_dir, config in ((".local/bin", ".claude"), ("other/bin", "other/config")):
            extra = {} if config == ".claude" else {"DISPATCH_BIN_DIR": f"{self.home}/{bin_dir}", "CLAUDE_CONFIG_DIR": f"{self.home}/{config}"}
            for _ in range(2):
                subprocess.run([str(INSTALL)], env={**env, **extra}, check=True, capture_output=True, timeout=60)
            settings = json.loads((self.home / config / "settings.json").read_text())
            commands = [h["command"] for group in settings["hooks"]["SessionStart"] for h in group["hooks"]]
            self.assertEqual(commands, [f'"$HOME/{bin_dir}/dispatch-context"', f'"$HOME/{bin_dir}/dispatch-handoff"'])
            self.assertTrue((self.home / bin_dir / "dispatch-handoff").exists())


if __name__ == "__main__":
    unittest.main()
