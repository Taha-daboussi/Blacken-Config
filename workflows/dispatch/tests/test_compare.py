"""Only the bundled fictional feed and temporary task scripts are used."""
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
COMPARE = ROOT / "bin/dispatch-compare"
SCRIPT = '''
from pathlib import Path
@step(1, "Open the feed")
def first(page, base):
    page.set_content(Path(__file__).with_name("feed.html").read_text(encoding="utf-8"))

@step(2, "Filter the posts")
def second(page, base):
    page.locator("#following").click()
'''


class Comparison(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.task = Path(tmp.name)

    def command(self, *args, success=True):
        cmd = [str(COMPARE)]
        if os.name == "nt":
            cmd = [os.getenv("GIT_BASH", "C:/Program Files/Git/bin/bash.exe"), str(COMPARE)]
        result = subprocess.run([*cmd, *args], capture_output=True, text=True, timeout=100)
        self.assertEqual(result.returncode == 0, success, result.stdout + result.stderr)

    def test_demo(self):
        self.command("--demo", "--output", self.task)
        folder, = self.task.glob("compare-*")
        result = json.loads((folder / "results.json").read_text())
        self.assertEqual(result["status"], "complete")
        self.assertEqual(len(result["frames"]), 168)
        self.assertEqual(len(list(folder.glob("*.png"))), 12)
        self.assertTrue((folder / "index.html").is_file())
        for frame in result["frames"]:
            a, b = frame["views"]
            self.assertEqual(a["state"], b["state"])
            for view in (a, b):
                self.assertGreater((folder / view["file"]).stat().st_size, 0)

    def test_task_guard_and_assertions(self):
        args = ["--task", self.task, "--url", "http://127.0.0.1"]
        (self.task / "feed.html").write_bytes((ROOT / "compare/feed.html").read_bytes())
        script = self.task / "ui-steps.py"
        script.write_text(SCRIPT)
        self.command(*args, success=False)
        self.assertFalse((self.task / "comparisons").exists())
        script.write_text(SCRIPT + '\ndef check_guest(page):\n    assert page.locator("article").count() == 5\n')
        self.command(*args)
        report, = (self.task / "comparisons").glob("*/results.json")
        self.assertEqual(len(json.loads(report.read_text())["frames"]), 3)
        self.assertFalse((self.task / "shots").exists())
        script.write_text(SCRIPT + '\ndef check_guest(page):\n    return False\n')
        self.command(*args, success=False)
        self.command(*args[:-1], "http://127.0.0.1/?token=private", success=False)
