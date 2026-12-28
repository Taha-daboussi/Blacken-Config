import glob
import json
import os
import re
import shutil
import subprocess
import sys
import time

HOME = os.path.expanduser("~")
DATA = os.path.join(os.environ.get("XDG_DATA_HOME") or os.path.join(HOME, ".local", "share"), "dispatch")
STATE = os.path.join(os.environ.get("XDG_STATE_HOME") or os.path.join(HOME, ".local", "state"), "dispatch")
CONFIG = os.path.join(os.environ.get("XDG_CONFIG_HOME") or os.path.join(HOME, ".config"), "dispatch")
CLAUDE = os.environ.get("CLAUDE_CONFIG_DIR") or os.path.join(HOME, ".claude")
PROC = "/proc"
SKILL = os.path.join(CLAUDE, "skills", "dispatch")
COMPLAINTS = os.path.join(DATA, "complaints")
NOTES = ("handoff.md", "report.md", "task.md", "plan.md", "questions.md", "expected.md", "investigation.md",
         "challenge.md", "critic.md", "feedback.md", "pr-body.md")
NOTE_LIMIT = 200_000
TALK_LIMIT = 4_000_000
AGENTS = 20
STEPS = 4
STEP_LIMIT = 120
CHAT_LIMIT = 40
PER_TASK = 2
MARKS = ("open", "tonight", "closed")
STATES = MARKS + ("started", "failed")
SAFE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]*$")


class StoreError(Exception):
    pass


class NoMessages(StoreError):
    pass


def read_text(path, limit=None):
    try:
        with open(path, encoding="utf-8", errors="replace") as f:
            return f.read(limit) if limit else f.read()
    except FileNotFoundError:
        return None


def read_json(path):
    text = read_text(path)
    if text is None:
        return None
    try:
        return json.loads(text)
    except ValueError as e:
        raise StoreError(f"{path} is not valid JSON: {e}")


def write_json(path, value):
    tmp = f"{path}.{os.getpid()}.tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(value, f, indent=1, ensure_ascii=False)
    os.replace(tmp, path)


def commit_of(folder):
    if not os.path.isdir(folder) or not shutil.which("git"):
        return None
    out = subprocess.run(["git", "-C", folder, "log", "-1", "--format=%h%x09%ct", "--", "."],
                         capture_output=True, text=True, stdin=subprocess.DEVNULL)
    if out.returncode or not out.stdout.strip():
        return None
    sha, at = out.stdout.strip().split("\t")
    return {"commit": sha, "at": int(at)}


def dispatch_source():
    skill = os.path.realpath(SKILL)
    return os.path.dirname(skill) if os.path.isdir(skill) else None


def read_steps(path):
    rows = []
    for line in (read_text(path) or "").splitlines():
        parts = line.split("\t")
        if len(parts) == 4 and parts[0].isdigit():
            rows.append({"at": int(parts[0]), "n": int(parts[1]), "label": parts[2], "waiting": parts[3] == "1"})
    return rows


def known_repos():
    if not os.path.isdir(CONFIG):
        return []
    names = [n for n in os.listdir(CONFIG) if os.path.isfile(os.path.join(CONFIG, n, "BLACKFILE.md"))]
    return sorted(names, key=len, reverse=True)


def repo_of(name, folder, repos):
    for repo in repos:
        if name.startswith(repo + "-"):
            return repo
    m = re.search(r"/dispatch/([^/\s]+)/BLACKFILE\.md", read_text(os.path.join(folder, "task.md"), 20_000) or "")
    return m.group(1) if m else None


def tmux_terminals():
    if not shutil.which("tmux"):
        return []
    out = subprocess.run(["tmux", "list-windows", "-a", "-F", "#{@dispatch_term}"],
                         capture_output=True, text=True, stdin=subprocess.DEVNULL)
    return [t for t in out.stdout.split() if t] if out.returncode == 0 else []


def task_cost(folder):
    stats = read_json(os.path.join(folder, "stats.json")) or {}
    costs = stats.get("costs") or {}
    return round(sum(costs.values()), 2) if costs else None


def note_times(folder):
    paths = {f: os.path.join(folder, f) for f in NOTES}
    return {f: os.path.getmtime(p) for f, p in paths.items() if os.path.isfile(p)}


def tasks():
    records = read_json(os.path.join(DATA, "steps.json")) or {}
    by_folder, loose = {}, []
    for key, rec in records.items():
        folder = os.path.basename((rec.get("task_dir") or "").rstrip("/\\"))
        if not folder:
            loose.append((key, rec))
        elif folder not in by_folder or rec["since"] > by_folder[folder]["since"]:
            by_folder[folder] = rec
    repos, out = known_repos(), []
    for name in sorted(os.listdir(DATA)) if os.path.isdir(DATA) else []:
        folder = os.path.join(DATA, name)
        if not os.path.isdir(folder):
            continue
        rows = read_steps(os.path.join(folder, "steps.tsv"))
        if not rows:
            continue
        rec, last = by_folder.get(name) or {}, rows[-1]
        meta = read_json(os.path.join(folder, "dispatch.json")) or {}
        lane = read_json(os.path.join(folder, "lane.json")) or {}
        same = rec.get("n") == last["n"] and rec.get("label") == last["label"]
        repo = meta.get("repo") or repo_of(name, folder, repos)
        slug = name[len(repo) + 1:] if repo and name.startswith(repo + "-") else name
        out.append({"id": name, "repo": repo, "title": rec.get("title") or meta.get("title") or slug, "slug": slug,
                    "n": last["n"], "label": last["label"], "waiting": last["waiting"],
                    "wait_msg": rec.get("wait_msg") if last["waiting"] and same else "",
                    "since": last["at"], "started": rows[0]["at"], "terminal": rec.get("terminal"),
                    "type": meta.get("type"), "branch": meta.get("branch"), "version": meta.get("version"),
                    "lane": lane.get("lane"), "cost": task_cost(folder), "has_folder": True, "files": note_times(folder)})
    for key, rec in loose:
        cwd = re.split(r"[/\\]", rec.get("cwd") or "")[-1]
        out.append({"id": key, "repo": next((r for r in repos if cwd == r or cwd.startswith(r + "-")), cwd or None),
                    "title": rec.get("title") or key, "slug": key, "n": rec["n"], "label": rec["label"],
                    "waiting": rec["waiting"], "wait_msg": rec.get("wait_msg"), "since": rec["since"],
                    "started": rec["since"], "terminal": rec.get("terminal"), "type": None, "branch": None,
                    "version": None, "lane": None, "cost": None, "has_folder": False})
    return out


def queue():
    root, out = os.path.join(DATA, "queue"), []
    for base, _, files in os.walk(root):
        for f in sorted(files):
            if f.endswith((".json", ".failed", ".run")):
                q = read_json(os.path.join(base, f)) or {}
                out.append({"name": q.get("name"), "title": q.get("title") or q.get("name"), "type": q.get("type"),
                            "repo": os.path.basename(q.get("repo") or ""), "queued_at": q.get("queued_at"),
                            "failed": f.endswith(".failed")})
    return out


def complaints():
    out = []
    for f in sorted(os.listdir(COMPLAINTS)) if os.path.isdir(COMPLAINTS) else []:
        if f.endswith(".json"):
            out.append(read_json(os.path.join(COMPLAINTS, f)))
    return out


def sync_errors():
    out = []
    for f in sorted(os.listdir(STATE)) if os.path.isdir(STATE) else []:
        if f.startswith("sync-error-"):
            text = (read_text(os.path.join(STATE, f), 400) or "").strip()
            if text:
                out.append(text)
    return out


def snapshot():
    source = dispatch_source()
    return {"installed": bool(source), "version": commit_of(source) if source else None,
            "config": commit_of(CONFIG), "tasks": tasks(), "queue": queue(), "complaints": complaints(),
            "sync_errors": sync_errors(), "tmux": tmux_terminals(), "now": int(time.time())}


def safe(name):
    if not SAFE.match(name):
        raise StoreError(f"bad name: {name!r}")
    return name


def detail(name):
    folder = os.path.join(DATA, safe(name))
    if not os.path.isdir(folder):
        raise StoreError(f"no task folder {name}")
    notes = []
    for f in NOTES:
        text = read_text(os.path.join(folder, f), NOTE_LIMIT + 1)
        if text and text.strip():
            notes.append({"name": f, "text": text[:NOTE_LIMIT], "cut": len(text) > NOTE_LIMIT})
    return {"id": name, "folder": folder, "steps": read_steps(os.path.join(folder, "steps.tsv")), "notes": notes}


def complain(title, what, reproduce, cost, task, repo, main, space, step):
    os.makedirs(COMPLAINTS, exist_ok=True)
    fields = {"title": title, "what": what, "reproduce": reproduce, "cost": cost}
    for k, v in fields.items():
        if not v.strip():
            raise StoreError(f"{k} is empty")
    if sum(1 for c in complaints() if c["task"] == task) >= PER_TASK:
        raise StoreError(f"this task already has {PER_TASK} complaints; keep only the worst")
    source = dispatch_source()
    for i in range(1, PER_TASK + 1):
        cid = f"{safe(task)}-{i}"
        path = os.path.join(COMPLAINTS, cid + ".json")
        record = dict(fields, id=cid, task=task, repo=repo, main=main, space=space, step=step,
                      version=(commit_of(source) or {}).get("commit") if source else None,
                      created=int(time.time()), state="open")
        try:
            with open(path, "x", encoding="utf-8") as f:
                json.dump(record, f, indent=1, ensure_ascii=False)
            return record
        except FileExistsError:
            continue
    raise StoreError(f"no free complaint number for {task}")


def update(cid, state, **extra):
    if state not in STATES:
        raise StoreError(f"state must be one of {', '.join(STATES)}")
    path = os.path.join(COMPLAINTS, safe(cid) + ".json")
    record = read_json(path)
    if record is None:
        raise StoreError(f"no complaint {cid}")
    record.update(extra, state=state, changed=int(time.time()))
    if state == "tonight":
        record.pop("error", None)
    write_json(path, record)
    return record


def mark(cid, state):
    if state not in MARKS:
        raise StoreError(f"state must be one of {', '.join(MARKS)}")
    path = os.path.join(COMPLAINTS, safe(cid) + ".json")
    current = read_json(path)
    if current and current["state"] == "started" and state == "tonight":
        raise StoreError(f"a task already works on {cid}; reopen it first")
    return update(cid, state)


def tail(path):
    with open(path, "rb") as f:
        f.seek(max(0, os.path.getsize(path) - TALK_LIMIT))
        return f.read().decode("utf-8", "replace").splitlines()


def claude_folder(pid):
    try:
        with open(os.path.join(PROC, pid, "environ"), "rb") as f:
            started = dict(v.split(b"=", 1) for v in f.read().split(b"\0") if b"=" in v)
    except OSError:
        return CLAUDE
    if not started:
        return CLAUDE
    return os.fsdecode(started.get(b"CLAUDE_CONFIG_DIR", b"")) or os.path.join(HOME, ".claude")


def conversation(pid):
    if not re.fullmatch(r"\d{1,10}", pid):
        raise StoreError("bad process id")
    folder = claude_folder(pid)
    session = (read_json(os.path.join(folder, "sessions", f"{pid}.json")) or {}).get("sessionId")
    paths = glob.glob(os.path.join(glob.escape(folder), "projects", "*", f"{session}.jsonl")) if session and SAFE.match(session) else None
    if paths is None:
        raise StoreError("The conversation of this pane was not found.")
    if not paths:
        raise NoMessages("This conversation has no messages yet.")
    return max(paths, key=os.path.getmtime)


def pending(pid):
    path = conversation(pid)
    agents = glob.glob(os.path.join(glob.escape(path.removesuffix(".jsonl")), "subagents", "**", "*.jsonl"), recursive=True)
    waiting = {}
    for file in [path, *sorted(agents, key=os.path.getmtime)[-AGENTS:]]:
        for line in tail(file):
            if '"tool_use"' not in line and '"tool_result"' not in line:
                continue
            try:
                entry = json.loads(line)
            except ValueError:
                continue
            content = (entry.get("message") or {}).get("content")
            if entry.get("type") not in ("assistant", "user") or not isinstance(content, list):
                continue
            for block in content:
                if block.get("type") == "tool_use" and isinstance((block.get("input") or {}).get("command"), str):
                    waiting[block["id"]] = block["input"]["command"]
                elif block.get("type") == "tool_result":
                    waiting.pop(block.get("tool_use_id"), None)
    return [{"id": i, "command": c} for i, c in waiting.items()]


def talk(pid):
    lines = tail(conversation(pid))
    question = said = None
    for line in lines:
        try:
            entry = json.loads(line)
        except ValueError:
            continue
        who, content = entry.get("type"), (entry.get("message") or {}).get("content")
        if who not in ("assistant", "user") or entry.get("isSidechain") or not isinstance(content, list):
            continue
        for block in content:
            kind = block.get("type")
            if kind == "text" and who == "assistant":
                said = {"id": entry.get("uuid"), "text": block["text"]}
            elif kind == "tool_use" and who == "assistant" and block.get("name") == "AskUserQuestion":
                question = {"id": block["id"], "answer": None, "questions": [
                    {"question": q["question"], "header": q.get("header") or "", "multi": bool(q.get("multiSelect")),
                     "options": [{k: o.get(k) or "" for k in ("label", "description", "preview")} for o in q["options"]]}
                    for q in block["input"]["questions"]]}
            elif kind == "tool_result" and who == "user" and question and block.get("tool_use_id") == question["id"]:
                result, body = entry.get("toolUseResult"), block.get("content")
                given = result.get("answers") if isinstance(result, dict) else None
                question["answer"] = (given and "\n".join(map(str, given.values()))
                                      or (body if isinstance(body, str) else "\n".join(b.get("text", "") for b in body or [])))
    return {"question": question, "said": said}


def words(content):
    if isinstance(content, str):
        return content.strip()
    return "\n".join(b.get("text") or "" for b in content or [] if b.get("type") == "text").strip()


def typed(entry, text):
    if not text or entry.get("isMeta") or entry.get("isCompactSummary"):
        return False
    origin = entry.get("origin")
    return origin.get("kind") == "human" if isinstance(origin, dict) else not text.startswith("<")


def step(block):
    name, given = str(block.get("name") or ""), block.get("input") or {}
    path = given.get("file_path") or given.get("notebook_path")
    if path:
        file = re.split(r"[/\\]", str(path))[-1]
        text = f"{name} {file}"
    else:
        what = next((given[k] for k in ("description", "pattern", "query", "skill") if isinstance(given.get(k), str)), "")
        tool = name.rpartition("__")[2].replace("_", " ")
        text = (what or "Run a command") if name == "Bash" else f"{tool} {what}"
    return " ".join(text.split())[:STEP_LIMIT]


def chat(pid):
    found, helpers, steps = [], 0, []
    try:
        lines = tail(conversation(pid))
    except NoMessages:
        return {"messages": [], "helpers": 0, "steps": [], "count": 0}
    for line in lines:
        try:
            entry = json.loads(line)
        except ValueError:
            continue
        if entry.get("isSidechain"):
            continue
        kind, extra = entry.get("type"), entry.get("attachment") or {}
        if kind in ("user", "assistant"):
            helpers = 0
        elif entry.get("subtype") == "turn_duration":
            helpers = entry.get("pendingBackgroundAgentCount") or 0
        content = (entry.get("message") or {}).get("content")
        text = words(content)
        who = "agent" if kind == "assistant" and text else "you" if kind == "user" and typed(entry, text) else None
        if kind == "attachment" and extra.get("type") == "queued_command" and extra.get("commandMode") == "prompt":
            text = words(extra.get("prompt"))
            who = "you" if typed(extra, text) else None
        if who:
            steps = []
        if kind == "assistant" and isinstance(content, list):
            steps += [step(b) for b in content if b.get("type") == "tool_use"]
        if who:
            found.append({"id": entry.get("uuid"), "who": who, "text": text, "at": entry.get("timestamp")})
    return {"messages": found[-CHAT_LIMIT:], "helpers": helpers, "steps": steps[-STEPS:], "count": len(steps)}


def chats(pids):
    out = {}
    for pid in pids:
        try:
            out[pid] = chat(pid)
        except (StoreError, OSError) as e:
            out[pid] = {"error": str(e)}
    return out


def main(argv):
    if argv[:1] == ["snapshot"] and len(argv) == 1:
        return snapshot()
    if argv[:1] == ["detail"] and len(argv) == 2:
        return detail(argv[1])
    if argv[:1] == ["mark"] and len(argv) == 3:
        return mark(argv[1], argv[2])
    if argv[:1] == ["talk"] and len(argv) == 2:
        return talk(argv[1])
    if argv[:1] == ["pending"] and len(argv) == 2:
        return pending(argv[1])
    if argv[:1] == ["chats"] and len(argv) > 1:
        return chats(argv[1:])
    raise StoreError("usage: store.py snapshot | detail <task> | mark <complaint> <state> | talk <pid> | pending <pid> | chats <pid>...")


if __name__ == "__main__":
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    try:
        print(json.dumps({"ok": main(sys.argv[1:])}, ensure_ascii=False))
    except (StoreError, OSError) as e:
        print(json.dumps({"error": str(e)}, ensure_ascii=False))
