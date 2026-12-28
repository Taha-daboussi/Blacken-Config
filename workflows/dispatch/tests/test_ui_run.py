"""Run with python3 -m unittest discover -s tests. Only the loopback fixture is used."""
import json
import os
from pathlib import Path
import subprocess
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

RUNNER = Path(__file__).resolve().parents[1] / "bin" / "dispatch-ui-run"
STEPS = '''
@step(1, "Open", area="screen")
def start(page, base):
    page.goto(base)

@step(2, "Click", area="screen")
def click(page, base):
    page.get_by_role("button").click()
'''
CHECK = '''
def check_guest(page):
    assert page.locator("output").inner_text() == "Done", "wrong result"
'''


class Fixture(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path == "/":
            self.server.visits += 1
        self.send_response(200)
        self.send_header("Content-Type", "text/html")
        self.end_headers()
        self.wfile.write(b"""<button onclick="document.querySelector('output').textContent='Done'">
          Test</button><output>Ready</output>""")

    def do_POST(self):
        self.server.writes += 1
        self.send_response(204)
        self.end_headers()

    def log_message(self, *args):
        pass


class Runner(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), Fixture)
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()
        cls.url = f"http://127.0.0.1:{cls.server.server_port}"

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()

    def setUp(self):
        self.server.visits = self.server.writes = 0
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.task = Path(tmp.name)
        self.check = self.task / "checks/after.json"

    def run_case(self, script, *options, side="after", url=None, fail=False, missing=False):
        (self.task / "ui-steps.py").write_text(script)
        env = os.environ.copy()
        if missing:
            env["DISPATCH_BLOOD_BROWSER"] = str(self.task / "missing")
        result = subprocess.run(["uv", "run", "--no-project", "--script", RUNNER, "--task", self.task,
                                 "--url", url or self.url, "--side", side, *options],
                                env=env, text=True, capture_output=True, timeout=60)
        self.assertEqual(result.returncode, 1 if fail else 0, result.stdout + result.stderr)

    def test_fast_guest(self):
        self.run_case(STEPS + CHECK, "--functional")
        result = json.loads(self.check.read_text())
        self.assertEqual(result["browser"], "blood", result)
        self.assertTrue(result["passed"])
        self.assertFalse((self.task / "shots").exists())
        self.assertEqual(self.server.visits, 1)

    def test_fallback(self):
        self.run_case(STEPS + CHECK, "--functional", missing=True)
        result = json.loads(self.check.read_text())
        self.assertEqual(result["browser"], "chromium")
        self.assertTrue(result["fallback"])
        self.assertEqual(self.server.visits, 1)

    def test_wrong_result_fails(self):
        self.run_case(STEPS + CHECK.replace('"Done"', '"No"'), "--functional", fail=True)
        result = json.loads(self.check.read_text())
        self.assertFalse(result["passed"])
        self.assertIn("wrong result", result["failure"])
        self.assertEqual(self.server.visits, 1)

    def test_block_write(self):
        script = STEPS + CHECK.replace("    assert", """    page.evaluate("fetch('/save', {method:'POST'}).catch(()=>{})")
    assert""")
        self.run_case(script, "--functional", fail=True)
        self.assertEqual(self.server.writes, 0)
        self.assertEqual(self.server.visits, 1)
        self.assertIn("POST", self.check.read_text())

    def test_unsafe_or_unmarked_refused(self):
        self.run_case(STEPS, "--functional", fail=True)
        self.run_case(STEPS + CHECK, "--functional", url=self.url + "/?token=secret", fail=True)
        self.run_case(STEPS + CHECK, "--functional", side="after-phone", fail=True)
        self.assertEqual(self.server.visits, 0)

    def test_hybrid_keeps_chromium_evidence(self):
        self.run_case(STEPS + CHECK)
        out = self.task / "shots/after"
        result = json.loads((out / "run.json").read_text())
        self.assertTrue(result["browser"].startswith("chromium "))
        self.assertEqual(result["functional"]["browser"], "blood")
        self.assertTrue(result["functional"]["passed"])
        self.assertEqual(self.server.visits, 2)
        self.assertIn("Done", (out / "02.dom.txt").read_text())
        for ext in ("png", "dom.txt", "ocr.txt", "errors.json"):
            self.assertTrue((out / f"02.{ext}").is_file(), ext)

    def test_no_replay_for_unmarked_script(self):
        self.run_case(STEPS)
        self.assertEqual(self.server.visits, 1)
        self.assertFalse(self.check.exists())

    def test_blocked_action_never_reaches_evidence_pass(self):
        script = STEPS + CHECK.replace("    assert", """    page.evaluate("fetch('/save', {method:'POST'}).catch(()=>{})")
    assert""")
        self.run_case(script, fail=True)
        self.assertEqual(self.server.writes, 0)
        self.assertEqual(self.server.visits, 1)
        self.assertFalse((self.task / "shots/after/run.json").exists())

    def test_functional_preserves_evidence(self):
        out = self.task / "shots/after"
        out.mkdir(parents=True)
        (out / "run.json").write_text("saved")
        self.run_case(STEPS + CHECK, "--functional")
        self.assertEqual((out / "run.json").read_text(), "saved")

    def test_wrong_result_stops_full_run(self):
        self.run_case(STEPS + CHECK.replace('"Done"', '"No"'), fail=True)
        self.assertEqual(self.server.visits, 1)
        self.assertFalse(json.loads(self.check.read_text())["passed"])

    def test_phone_keeps_chromium(self):
        self.run_case(STEPS + CHECK, side="after-phone")
        out = self.task / "shots/after-phone"
        self.assertNotIn("functional", json.loads((out / "run.json").read_text()))
        self.assertTrue((out / "02.layout.json").exists())
        self.assertEqual(self.server.visits, 1)

    def test_hybrid_fallback_keeps_reason(self):
        self.run_case(STEPS + CHECK, missing=True)
        result = json.loads((self.task / "shots/after/run.json").read_text())
        self.assertEqual(result["functional"]["browser"], "chromium")
        self.assertTrue(result["functional"]["fallback"])
        self.assertTrue(result["functional"]["passed"])
