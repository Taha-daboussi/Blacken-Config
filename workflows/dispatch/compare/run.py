# /// script
# requires-python = ">=3.10"
# dependencies = ["playwright==1.66.1", "bloodwright==0.1.0a3"]
# ///
"""Watch the same guest flow in Blood Browser and Chromium. Keep normal E2E evidence separate."""
import argparse
import json
import os
import runpy
import shutil
import sys
import time
import webbrowser
from contextlib import ExitStack
from datetime import datetime
from pathlib import Path
from urllib.parse import urlsplit

from bloodwright.launcher import launch_browser
from playwright.sync_api import sync_playwright

HERE = Path(__file__).resolve().parent
RUNNER = HERE.parent / "bin" / "dispatch-ui-run"
if not RUNNER.is_file():
    profile = Path(os.getenv("CLAUDE_CONFIG_DIR", Path.home() / ".claude"))
    RUNNER = (profile / "skills/dispatch").resolve().parent / "bin/dispatch-ui-run"
ui = runpy.run_path(str(RUNNER))
ENGINES = ("blood", "chromium")


def demo_steps():
    source = (HERE / "feed.html").read_text(encoding="utf-8")
    yield "Open the feed", lambda p: p.set_content(source), True
    yield "Expand the first post", lambda p: p.locator("#more").click(), True

    def glide(start, end, count):
        for i in range(1, count + 1):
            t = i / count
            y = round(start + (end - start) * (3*t*t - 2*t*t*t))
            yield "Scroll down" if start < end else "Return to top", lambda p, y=y: p.evaluate("y => scrollTo(0,y)", y), False

    yield from glide(0, 920, 42)
    yield "Read the next posts", lambda p: None, True
    yield from glide(920, 1800, 42)
    yield "Capture the lower feed", lambda p: None, True
    yield from glide(1800, 0, 42)
    yield "Switch to Following", lambda p: p.locator("#following").click(), True
    yield from glide(0, 720, 36)
    yield "Read the filtered feed", lambda p: None, True


def guest_steps(task, url):
    steps, _, check = ui["load_script"](task / "ui-steps.py")
    desktop, _ = ui["steps_of_pass"](steps, False)
    if not desktop or not callable(check):
        sys.exit("Comparison requires repeatable desktop steps and check_guest(page).")
    for step in desktop:
        yield step["action"], lambda p, s=step: s["fn"](p, url), True
    def verify(page):
        if check(page) is False:
            raise AssertionError("check_guest returned false")

    yield "Verify guest result", verify, True


def capture(args, out, steps, size):
    frames, start_ms = [], []
    report = dict(frames=frames, startup=start_ms, size=size, status="running")

    def publish():
        tmp = out / "timeline.tmp"
        tmp.write_text("window.timeline=" + json.dumps(report) + ";", encoding="utf-8")
        tmp.replace(out / "timeline.js")

    def guard(route):
        if (args.demo and not route.request.url.startswith(("data:", "about:", "blob:"))) or route.request.method not in ("GET", "HEAD", "OPTIONS"):
            blocked.append(route.request.method)
            route.abort()
        else:
            route.continue_()

    shutil.copyfile(HERE / "viewer.html", out / "index.html")
    publish()
    print(out / "index.html", flush=True)
    if args.open and not webbrowser.open((out / "index.html").as_uri()):
        print("No desktop browser found. Open the replay manually.", file=sys.stderr)
    blocked, pages = [], []
    try:
        with sync_playwright() as play, ExitStack() as stack:
            for engine in ENGINES:
                start = time.monotonic()
                if args.demo and engine == "blood" and os.name != "nt":
                    process = launch_browser(engine="blood", timeout=12000)
                    stack.callback(process.close)
                    browser = play.chromium.connect_over_cdp(process.endpoint, timeout=10000)
                    stack.callback(browser.close)
                else:
                    browser = stack.enter_context(ui["guest_browser"](play, engine, args.url))
                context = browser.new_context(viewport=dict(zip(("width", "height"), size)), service_workers="block")
                context.route("**/*", guard)
                recorder = ui["Recorder"](context, [urlsplit(args.url).netloc])
                page = context.new_page()
                page.set_default_timeout(10000)
                pages.append((page, recorder))
                start_ms.append(round((time.monotonic() - start)*1000))

            for index, (title, action, checkpoint) in enumerate(steps):
                frame = dict(title=title, checkpoint=checkpoint, views=[])
                for engine, (page, recorder) in zip(ENGINES, pages):
                    start = time.monotonic()
                    action(page)
                    name = f"{index:04}-{engine}." + ("png" if checkpoint else "jpg")
                    opts = {} if checkpoint else {"quality": 82}
                    page.screenshot(path=out / name, **opts)
                    ms = round((time.monotonic() - start)*1000, 1)
                    state = page.evaluate("() => [scrollY, document.querySelectorAll('article').length, !!document.querySelector('#detail')]" if args.demo else "() => [scrollY]")
                    if blocked or recorder.entries:
                        raise RuntimeError(f"{engine}: {blocked or recorder.entries[0]['kind']} at {title}")
                    frame["views"].append(dict(file=name, ms=ms, state=state))
                frames.append(frame)
                publish()
                if checkpoint:
                    print(index, title, [v["ms"] for v in frame["views"]], flush=True)
                if args.demo and args.open and checkpoint:
                    time.sleep(1.3)
            if args.demo and any(p.locator("article").count() != 5 for p, _ in pages):
                raise AssertionError("The Following filter failed")
        report["status"] = "complete"
    except BaseException:
        report["status"] = "failed"
        raise
    finally:
        publish()
        (out / "results.json").write_text(json.dumps(report, indent=2), encoding="utf-8")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--demo", action="store_true", help="run the offline fictional feed")
    mode.add_argument("--task", type=Path, help="approved guest task folder with ui-steps.py")
    parser.add_argument("--url", default="", help="approved guest app URL for --task")
    parser.add_argument("--open", action="store_true", help="open the local live viewer, then replay")
    parser.add_argument("--output", type=Path, help="parent for a new timestamped comparison")
    args = parser.parse_args()
    if args.demo:
        if args.url:
            parser.error("--demo is offline and does not accept --url")
        steps, size = demo_steps(), [800, 760]
        root = Path.home() / "Downloads" / "browser-comparison"
    else:
        args.url = args.url.rstrip("/")
        if not ui["guest_url"](args.url):
            parser.error("--task needs a clean public HTTPS or approved loopback URL")
        steps, size = list(guest_steps(args.task, args.url)), [1440, 900]
        root = args.task / "comparisons"
    out = (args.output or root).resolve() / datetime.now().strftime("compare-%Y%m%d-%H%M%S-%f")
    out.mkdir(mode=0o700, parents=True)
    capture(args, out, steps, size)


if __name__ == "__main__":
    main()
