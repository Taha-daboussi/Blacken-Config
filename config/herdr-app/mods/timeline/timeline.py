#!/usr/bin/env python3
import hashlib
import json
import os
import re
import shutil
import struct
import subprocess
import sys
import time
from datetime import datetime

HOME = os.path.expanduser("~")
CLAUDE = os.environ.get("CLAUDE_CONFIG_DIR") or os.path.join(HOME, ".claude")
STATE = os.path.join(HOME, ".cache", "herdr-timeline")
MOD = os.path.dirname(os.path.abspath(__file__))
APP = os.path.dirname(os.path.dirname(MOD))
CACHE = os.path.join(MOD, ".cache")
STATE_VERSION = 4
IMAGE_EXT = (".png", ".jpg", ".jpeg", ".webp")
WANTED = (b'"type":"user"', b'"type":"assistant"', b'"type":"custom-title"', b'"type":"agent-name"', b'"subtype":"away_summary"')
URL = re.compile(r"https?://[^\s<>\"'`\]}|\\]+")
TAG_ONLY = re.compile(r"^</?[A-Za-z][\w-]*>$")
REMINDER = re.compile(r"<system-reminder>.*?</system-reminder>", re.S)
STAMP = re.compile(r"^(\d{4})-?(\d{2})-?(\d{2})[-_T ]?(\d{2})[-:.]?(\d{2})(?:[-:.]?(\d{2}))?[-_ ]+(.+)$")
ASK_TOOLS = ("AskUserQuestion", "ExitPlanMode")


def millis(stamp):
    try:
        return int(datetime.fromisoformat(str(stamp).replace("Z", "+00:00")).timestamp() * 1000)
    except ValueError:
        return 0


def find_transcript(session, cwd):
    projects = os.path.join(CLAUDE, "projects")
    name = session + ".jsonl"
    if cwd:
        own = os.path.join(projects, re.sub(r"[^A-Za-z0-9]", "-", cwd), name)
        if os.path.exists(own):
            return own
    try:
        for folder in os.listdir(projects):
            path = os.path.join(projects, folder, name)
            if os.path.exists(path):
                return path
    except OSError:
        return None
    return None


def clean_user(text):
    text = REMINDER.sub("", text)
    command = re.search(r"<command-name>(.*?)</command-name>", text, re.S)
    if command:
        args = re.search(r"<command-args>(.*?)</command-args>", text, re.S)
        return (command.group(1).strip() + " " + (args.group(1).strip() if args else "")).strip()
    shell = re.search(r"<bash-input>(.*?)</bash-input>", text, re.S)
    if shell:
        return "! " + shell.group(1).strip()
    for marker in ("<local-command-stdout>", "<local-command-caveat>", "<bash-stdout>", "<task-notification>", "<local-command-stderr>"):
        if marker in text:
            return ""
    text = text.strip()
    if text.startswith("[Request interrupted"):
        return ""
    return text


def first_line(text):
    for line in text.splitlines():
        line = line.strip()
        if not line or TAG_ONLY.match(line) or set(line) <= set("-=*_`~"):
            continue
        line = re.sub(r"^(#{1,6}|>|[-*+])\s+", "", line)
        line = re.sub(r"[*_`]{1,3}", "", line)
        if line:
            return line[:240]
    return text.strip()[:240]


def question_of(text):
    lines = [line.strip() for line in text.splitlines() if line.strip()]
    for line in reversed(lines[-3:]):
        plain = re.sub(r"[*_`]{1,3}", "", line).rstrip()
        if plain.endswith("?"):
            parts = re.split(r"(?<=[.!])\s+", plain)
            return parts[-1][:240]
    return None


def answer_of(content):
    if isinstance(content, list):
        content = "\n".join(part.get("text", "") for part in content if isinstance(part, dict))
    content = str(content or "")
    picked = re.findall(r'"="((?:[^"\\]|\\.)*)"', content)
    if picked:
        return ", ".join(picked)[:240]
    lowered = content.lower()
    if "approved your plan" in lowered:
        return "Approved the plan"
    if "doesn't want to proceed" in lowered or "rejected" in lowered:
        return "Rejected"
    return first_line(content)


def new_state(path, inode):
    return {"v": STATE_VERSION, "path": path, "inode": inode, "offset": 0, "title": None, "name": None, "branch": None,
            "model": None, "started": 0, "prompts": 0, "ev": [], "links": {}, "open": [], "recap": None}


def note_links(state, text, when):
    for url in URL.findall(text):
        url = url.rstrip(".,;:!?)*_'\"")
        if any(mark in url for mark in ("$", "{", "<", "*", "...", "\u2026")):
            continue
        if 12 <= len(url) <= 300 and url not in state["links"]:
            state["links"][url] = when
    if len(state["links"]) > 400:
        for url in sorted(state["links"], key=state["links"].get)[:100]:
            del state["links"][url]


def feed(state, obj):
    kind = obj.get("type")
    if kind == "custom-title":
        state["title"] = obj.get("customTitle") or state["title"]
        return
    if kind == "agent-name":
        state["name"] = obj.get("agentName") or state["name"]
        return
    if obj.get("isSidechain"):
        return
    when = millis(obj.get("timestamp"))
    if when and not state["started"]:
        state["started"] = when
    if obj.get("gitBranch"):
        state["branch"] = obj["gitBranch"]
    if kind == "system":
        if obj.get("subtype") == "away_summary" and obj.get("content"):
            state["recap"] = {"x": str(obj["content"])[:600], "t": when}
        return
    message = obj.get("message") or {}
    content = message.get("content")
    if kind == "user":
        if obj.get("isMeta"):
            return
        if isinstance(content, str):
            text = clean_user(content)
            if text:
                state["ev"].append({"k": "u", "t": when, "x": text[:2000]})
                state["prompts"] += 1
                note_links(state, text, when)
            return
        if not isinstance(content, list):
            return
        texts, images = [], 0
        for part in content:
            if not isinstance(part, dict):
                continue
            if part.get("type") == "text":
                texts.append(part.get("text", ""))
            elif part.get("type") == "image":
                images += 1
            elif part.get("type") == "tool_result" and part.get("tool_use_id") in state["open"]:
                state["open"].remove(part["tool_use_id"])
                state["ev"].append({"k": "r", "t": when, "x": answer_of(part.get("content"))})
        text = clean_user("\n".join(texts)) if texts else ""
        if text or images:
            label = text or ("[image]" if images == 1 else "[%d images]" % images)
            state["ev"].append({"k": "u", "t": when, "x": label[:2000]})
            state["prompts"] += 1
            note_links(state, text, when)
        return
    if kind == "assistant" and isinstance(content, list):
        if message.get("model") and message["model"] != "<synthetic>":
            state["model"] = message["model"]
        done = message.get("stop_reason") == "end_turn"
        for part in content:
            if not isinstance(part, dict):
                continue
            if part.get("type") == "text":
                text = (part.get("text") or "").strip()
                if text:
                    state["ev"].append({"k": "a", "t": when, "x": text[:6000 if done else 700], "end": done})
                    note_links(state, text, when)
            elif part.get("type") == "tool_use" and part.get("name") in ASK_TOOLS:
                asked = "Plan ready. Approve it?"
                questions = (part.get("input") or {}).get("questions") or []
                if questions and isinstance(questions[0], dict):
                    asked = str(questions[0].get("question") or asked)
                state["ev"].append({"k": "q", "t": when, "x": asked[:240]})
                state["open"].append(part.get("id"))
                state["open"] = state["open"][-20:]


def read_state(session, path):
    stat = os.stat(path)
    file = os.path.join(STATE, session + ".state.json")
    state = None
    try:
        with open(file) as handle:
            state = json.load(handle)
    except (OSError, ValueError):
        state = None
    if not state or state.get("v") != STATE_VERSION or state.get("path") != path or state.get("inode") != stat.st_ino or state.get("offset", 0) > stat.st_size:
        state = new_state(path, stat.st_ino)
    if state["offset"] == stat.st_size:
        return state, stat
    with open(path, "rb") as handle:
        handle.seek(state["offset"])
        while True:
            line = handle.readline()
            if not line.endswith(b"\n"):
                break
            state["offset"] += len(line)
            if not any(mark in line for mark in WANTED):
                continue
            try:
                feed(state, json.loads(line))
            except (ValueError, TypeError, AttributeError):
                continue
    os.makedirs(STATE, exist_ok=True)
    temp = file + ".tmp"
    with open(temp, "w") as handle:
        json.dump(state, handle, separators=(",", ":"))
    os.replace(temp, file)
    return state, stat


def rows_of(events):
    rows = []
    index = 0
    while index < len(events):
        event = events[index]
        kind = event["k"]
        if kind in ("u", "a"):
            group = [event]
            while index + 1 < len(events) and events[index + 1]["k"] == kind:
                index += 1
                group.append(events[index])
            if kind == "u":
                rows.append({"k": "you", "t": group[0]["t"], "x": first_line(group[0]["x"]), "n": len(group) - 1,
                             "msgs": [item["x"][:900] for item in group[:8]]})
            else:
                last = group[-1]
                ended = bool(last.get("end"))
                asked = question_of(last["x"]) if ended else None
                rows.append({"k": "asked" if asked else "claude", "t": last["t"], "x": asked or first_line(last["x"]),
                             "n": len(group) - 1, "end": ended, "msgs": [item["x"][:1500 if item is last else 500] for item in group[-8:]]})
        elif kind == "q":
            rows.append({"k": "asked", "t": event["t"], "x": event["x"], "n": 0, "end": True, "msgs": []})
        elif kind == "r":
            rows.append({"k": "you", "t": event["t"], "x": event["x"], "n": 0, "msgs": [], "answer": True})
        index += 1
    return rows


def split_links(links):
    plain, prs, issues, seen = [], [], [], set()
    for url, when in sorted(links.items(), key=lambda item: -item[1]):
        match = re.match(r"https?://([^/?#]+)([^#]*)", url)
        if not match:
            continue
        host, path = match.group(1), match.group(2)
        pull = re.match(r"/[^/]+/[^/]+/pull/(\d+)", path) if host == "github.com" else None
        issue = re.match(r"/[^/]+/[^/]+/issues/(\d+)", path) if host == "github.com" else None
        linear = re.match(r"/[^/]+/issue/([A-Za-z][A-Za-z0-9]*-\d+)", path) if host == "linear.app" else None
        if pull:
            label = "#" + pull.group(1)
            if ("p", label) not in seen:
                seen.add(("p", label))
                prs.append({"label": label, "url": url, "t": when})
        elif issue or linear:
            label = "#" + issue.group(1) if issue else linear.group(1).upper()
            if ("i", label) not in seen:
                seen.add(("i", label))
                issues.append({"label": label, "url": url, "t": when})
        else:
            key = (host, path.rstrip("/"))
            if key not in seen:
                seen.add(key)
                plain.append({"url": url, "host": host, "path": "" if path in ("", "/") else path, "t": when})
    return plain[:40], prs[:6], issues[:6]


def image_size(path):
    try:
        with open(path, "rb") as handle:
            head = handle.read(32)
            if head[:8] == b"\x89PNG\r\n\x1a\n":
                return struct.unpack(">II", head[16:24])
            if head[:2] == b"\xff\xd8":
                handle.seek(2)
                while True:
                    marker = handle.read(4)
                    if len(marker) < 4 or marker[0] != 0xFF:
                        break
                    size = struct.unpack(">H", marker[2:4])[0]
                    if 0xC0 <= marker[1] <= 0xCF and marker[1] not in (0xC4, 0xC8, 0xCC):
                        data = handle.read(5)
                        height, width = struct.unpack(">HH", data[1:5])
                        return width, height
                    handle.seek(size - 2, 1)
    except (OSError, struct.error):
        pass
    try:
        from PIL import Image
        with Image.open(path) as picture:
            return picture.size
    except Exception:
        return 0, 0


def cache_key(path, stat):
    return hashlib.sha1(("%s|%d|%d" % (path, stat.st_mtime_ns, stat.st_size)).encode()).hexdigest()[:20]


def thumb(path, stat):
    folder = os.path.join(CACHE, "thumb")
    target = os.path.join(folder, cache_key(path, stat) + ".png")
    if not os.path.exists(target):
        os.makedirs(folder, exist_ok=True)
        try:
            from PIL import Image
            with Image.open(path) as picture:
                picture = picture.convert("RGB")
                picture.thumbnail((480, 480))
                picture.save(target + ".tmp", "PNG")
            os.replace(target + ".tmp", target)
        except Exception:
            shutil.copyfile(path, target)
    return os.path.relpath(target, APP)


def sidecar_note(path):
    stem = os.path.splitext(path)[0]
    for ext in (".md", ".txt", ".note"):
        try:
            with open(stem + ext) as handle:
                return " ".join(handle.read(600).split())[:300]
        except OSError:
            continue
    try:
        with open(stem + ".json") as handle:
            data = json.load(handle)
        for key in ("note", "caption", "description", "summary"):
            if isinstance(data, dict) and data.get(key):
                return " ".join(str(data[key]).split())[:300]
    except (OSError, ValueError):
        pass
    return ""


def shot_entry(path, title, note, when=None):
    try:
        stat = os.stat(path)
    except OSError:
        return None
    width, height = image_size(path)
    if not width or not height:
        return None
    return {"src": path, "t": when or int(stat.st_mtime * 1000), "title": title, "note": note, "w": width, "h": height,
            "key": cache_key(path, stat)}


def project_names(cwd):
    names = []
    if cwd:
        names.append(os.path.basename(cwd.rstrip("/")))
        try:
            top = subprocess.run(["git", "-C", cwd, "rev-parse", "--show-toplevel"], capture_output=True, text=True, timeout=5)
            if top.returncode == 0 and top.stdout.strip():
                names.append(os.path.basename(top.stdout.strip()))
        except (OSError, subprocess.SubprocessError):
            pass
    return [name for index, name in enumerate(names) if name and name not in names[:index]]


def list_shots(cwd, since):
    shots = []
    for name in project_names(cwd):
        root = os.path.join(HOME, "screenshots", name)
        for folder, _dirs, files in os.walk(root):
            if folder[len(root):].count(os.sep) > 1:
                continue
            for file in files:
                if not file.lower().endswith(IMAGE_EXT):
                    continue
                path = os.path.join(folder, file)
                stem = os.path.splitext(file)[0]
                match = STAMP.match(stem)
                when, title = None, stem
                if match:
                    parts = [int(value) if value else 0 for value in match.groups()[:6]]
                    try:
                        when = int(datetime(*parts).timestamp() * 1000)
                        title = match.group(7)
                    except ValueError:
                        when = None
                entry = shot_entry(path, re.sub(r"[-_]+", " ", title).strip(), sidecar_note(path), when)
                if entry:
                    shots.append(entry)
        base = os.path.join(HOME, ".local", "share", "dispatch", name, "shots")
        try:
            sides = sorted(os.listdir(base))
        except OSError:
            sides = []
        for side in sides:
            folder = os.path.join(base, side)
            notes = {}
            try:
                with open(os.path.join(folder, "run.json")) as handle:
                    for step in json.load(handle).get("steps") or []:
                        text = " · ".join(str(step[key]) for key in ("action", "note") if step.get(key))
                        notes[os.path.basename(str(step.get("png") or "%02d.png" % int(step.get("n") or 0)))] = " ".join(text.split())[:300]
            except (OSError, ValueError, TypeError, AttributeError):
                notes = {}
            try:
                files = sorted(os.listdir(folder))
            except OSError:
                continue
            for file in files:
                if file.lower().endswith(IMAGE_EXT):
                    entry = shot_entry(os.path.join(folder, file), "%s %s" % (os.path.splitext(file)[0], side), notes.get(file, ""))
                    if entry:
                        shots.append(entry)
    shots = [shot for shot in shots if shot["t"] >= since - 120000]
    shots.sort(key=lambda shot: shot["t"])
    shots = shots[-80:]
    for shot in shots:
        try:
            shot["thumb"] = thumb(shot["src"], os.stat(shot["src"]))
        except OSError:
            shot["thumb"] = None
    return [shot for shot in shots if shot.get("thumb")]


def prune():
    limit = time.time() - 14 * 86400
    for folder in ("thumb", "full"):
        root = os.path.join(CACHE, folder)
        try:
            for file in os.listdir(root):
                path = os.path.join(root, file)
                if os.stat(path).st_mtime < limit:
                    os.remove(path)
        except OSError:
            continue


def read_card(session):
    try:
        with open(os.path.join(STATE, session + ".card.json")) as handle:
            return json.load(handle)
    except (OSError, ValueError):
        return None


def scan(session, cwd, limit):
    path = find_transcript(session, cwd)
    if not path:
        return {"ok": False, "error": "No transcript for this session"}
    state, stat = read_state(session, path)
    rows = rows_of(state["ev"])
    links, prs, issues = split_links(state["links"])
    answers = [{"t": event["t"], "x": event["x"]} for event in state["ev"] if event["k"] == "a" and event.get("end")][-6:]
    prune()
    return {"ok": True, "session": session, "transcript": path, "size": stat.st_size, "title": state["title"] or state["name"],
            "branch": state["branch"], "model": state["model"], "started": state["started"], "prompts": state["prompts"],
            "rows": rows[-limit:], "older": max(0, len(rows) - limit), "answers": answers, "links": links, "prs": prs,
            "issues": issues, "shots": list_shots(cwd, state["started"]), "card": read_card(session), "recap": state["recap"],
            "off": int(datetime.now().astimezone().utcoffset().total_seconds() * 1000)}


def digest(state):
    users = [event for event in state["ev"] if event["k"] in ("u", "r")]
    finals = [event for event in state["ev"] if event["k"] == "a"]
    asked = [event for event in state["ev"] if event["k"] == "q"]
    first = users[0]["x"][:1500] if users else ""
    later = "\n".join("- " + first_line(event["x"])[:300] for event in users[1:][-6:]) or "none"
    reply = finals[-1]["x"][:2500] if finals else "none"
    last = state["ev"][-1] if state["ev"] else None
    waiting = asked[-1]["x"] if asked and last and last["k"] == "q" else "none"
    _links, prs, issues = split_links(state["links"])
    return first, later, reply, waiting, ", ".join(item["label"] for item in prs) or "none", ", ".join(item["label"] for item in issues) or "none"


def claude_binary():
    found = shutil.which("claude")
    if found:
        return found
    for path in (os.path.join(HOME, ".local", "bin", "claude"), "/usr/local/bin/claude", "/usr/bin/claude"):
        if os.path.exists(path):
            return path
    return None


def clip(value, size):
    return " ".join(str(value or "").split())[:size]


def summarize(session, cwd):
    path = find_transcript(session, cwd)
    if not path:
        return {"ok": False, "error": "No transcript for this session"}
    state, _stat = read_state(session, path)
    if not state["prompts"]:
        return {"ok": False, "error": "No prompt in this session yet"}
    binary = claude_binary()
    if not binary:
        return {"ok": False, "error": "The claude program is not on PATH"}
    os.makedirs(STATE, exist_ok=True)
    lock = os.path.join(STATE, session + ".lock")
    try:
        if time.time() - os.stat(lock).st_mtime < 150:
            return {"ok": False, "error": "A summary already runs", "busy": True}
        os.remove(lock)
    except OSError:
        pass
    try:
        os.close(os.open(lock, os.O_CREAT | os.O_EXCL | os.O_WRONLY))
    except OSError:
        return {"ok": False, "error": "A summary already runs", "busy": True}
    try:
        first, later, reply, waiting, prs, issues = digest(state)
        ask = """You write a small status card for one coding agent session. Read the session below.

Session name: %s
Git branch: %s

First request (the task):
%s

Later requests, oldest first:
%s

Latest assistant reply:
%s

Question that the assistant waits on: %s
Pull requests seen: %s
Issues seen: %s

Reply with ONE line of JSON and nothing else, with these keys:
"title": the task of the whole session as a short command, max 48 characters. Example: "Redesign the pricing page".
"state": what happened so far and where the task is now, max 72 characters. Example: "Merged #131; checking checkout with the new plan names".
"done": true if the task is finished and nothing waits, else false.
"next": the one next step, for the agent or for the person, max 72 characters. Example: "Open a pull request for review".
"prs": pull request numbers of this task as strings like "#131", newest first, max 3.
"issues": issue ids of this task as strings like "#128" or "ABC-12", max 3.
Rules: simple English, no quotes inside values, no trailing periods, no markdown.""" % (
            state["title"] or state["name"] or "unknown", state["branch"] or "unknown", first or "none", later, reply, waiting, prs, issues)
        env = dict(os.environ)
        env.pop("CLAUDE_CODE_OAUTH_TOKEN", None)
        env["CLAUDE_SESSION_NAMER"] = "1"
        try:
            run = subprocess.run([binary, "-p", "--setting-sources", "local", "--no-session-persistence", "--strict-mcp-config", "--model", "haiku"],
                                 input=ask, capture_output=True, text=True, timeout=90, cwd=STATE, env=env)
        except subprocess.TimeoutExpired:
            return {"ok": False, "error": "The summary call took more than 90 seconds"}
        except OSError as error:
            return {"ok": False, "error": "Cannot start claude: %s" % error}
        if run.returncode != 0:
            return {"ok": False, "error": clip(run.stderr or run.stdout or "claude exited %d" % run.returncode, 300)}
        match = re.search(r"\{.*\}", run.stdout, re.S)
        try:
            data = json.loads(match.group(0)) if match else None
        except ValueError:
            data = None
        if not isinstance(data, dict) or not data.get("title"):
            return {"ok": False, "error": "The summary reply was not JSON: " + clip(run.stdout, 200)}
        card = {"title": clip(data.get("title"), 64), "state": clip(data.get("state"), 96), "done": data.get("done") is True,
                "next": clip(data.get("next"), 96),
                "prs": [clip(item, 16) for item in (data.get("prs") or []) if isinstance(item, (str, int))][:3],
                "issues": [clip(item, 16) for item in (data.get("issues") or []) if isinstance(item, (str, int))][:3],
                "at": int(time.time() * 1000), "prompts": state["prompts"]}
        temp = os.path.join(STATE, session + ".card.json.tmp")
        with open(temp, "w") as handle:
            json.dump(card, handle)
        os.replace(temp, os.path.join(STATE, session + ".card.json"))
        return {"ok": True, "card": card}
    finally:
        try:
            os.remove(lock)
        except OSError:
            pass


def full(path):
    real = os.path.realpath(path)
    allowed = (os.path.join(HOME, "screenshots") + os.sep, os.path.join(HOME, ".local", "share", "dispatch") + os.sep)
    if not real.startswith(allowed) or not real.lower().endswith(IMAGE_EXT):
        return {"ok": False, "error": "Not a screenshot path"}
    try:
        stat = os.stat(real)
    except OSError:
        return {"ok": False, "error": "The screenshot file is gone"}
    folder = os.path.join(CACHE, "full")
    target = os.path.join(folder, cache_key(real, stat) + os.path.splitext(real)[1].lower())
    if not os.path.exists(target):
        os.makedirs(folder, exist_ok=True)
        shutil.copyfile(real, target + ".tmp")
        os.replace(target + ".tmp", target)
    else:
        os.utime(target)
    width, height = image_size(real)
    return {"ok": True, "path": os.path.relpath(target, APP), "w": width, "h": height}


def main(argv):
    if len(argv) >= 3 and argv[0] == "scan" and re.fullmatch(r"[A-Za-z0-9-]{8,64}", argv[1]):
        limit = int(argv[3]) if len(argv) > 3 and argv[3].isdigit() else 400
        return scan(argv[1], argv[2], max(50, min(limit, 5000)))
    if len(argv) >= 3 and argv[0] == "summarize" and re.fullmatch(r"[A-Za-z0-9-]{8,64}", argv[1]):
        return summarize(argv[1], argv[2])
    if len(argv) >= 2 and argv[0] == "full":
        return full(argv[1])
    return {"ok": False, "error": "usage: timeline.py scan|summarize <session> <cwd> [limit] | full <image>"}


if __name__ == "__main__":
    try:
        result = main(sys.argv[1:])
    except Exception as error:
        result = {"ok": False, "error": "%s: %s" % (type(error).__name__, error)}
    sys.stdout.write(json.dumps(result, separators=(",", ":")))
