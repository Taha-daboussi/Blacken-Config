import hashlib
import json
import os
import re
import shutil
import subprocess
import time

import store

TIMEOUT = 40
STEP = 6
CONFIRM = 12
OPEN_PANE = "Open the pane and answer there."
OPTION = re.compile(r"^\s*(❯)?\s*(\d)\. (.+)$")
MORE = re.compile(r"^\s*↑ \d+ more lines")
HINT = re.compile(MORE.pattern + "|esc to cancel")
CONTROL = re.compile(r"[\x00-\x08\x0b-\x1f\x7f-\x9f]")


def hc(*args):
    env = {k: v for k, v in os.environ.items() if k != "HC_TERMINAL_ID"}
    out = subprocess.run(["hc", *args], capture_output=True, text=True, timeout=TIMEOUT, stdin=subprocess.DEVNULL, env=env)
    if out.returncode:
        raise store.StoreError(f"hc {args[0]} failed: {(out.stderr or out.stdout).strip()[:300]}")
    return out.stdout


def hc_json(*args):
    return json.loads(hc(*args))


def installed():
    return bool(shutil.which("hc"))


def screen(address):
    return hc_json("read", "--json", address)["text"]


def squash(text):
    return re.sub(r"[\s─│]+", "", text)


def wait_screen(address, test, seconds=STEP):
    end = time.monotonic() + seconds
    while True:
        text = screen(address)
        if test(text):
            return text
        if time.monotonic() > end:
            return None
        time.sleep(0.3)


def previews(question):
    return any(o["preview"] for o in question["options"])


def own_text(question):
    return question.get("own", not question["multi"] and not previews(question))


def check(questions, answers):
    if not isinstance(answers, list) or len(answers) != len(questions):
        raise store.StoreError("Answer each question.")
    for q, a in zip(questions, answers):
        text, pick = a.get("text"), a.get("pick")
        if text is not None:
            if not own_text(q):
                raise store.StoreError(f"This question does not take your own text here. {OPEN_PANE}")
            clean_text(text)
            continue
        if (not isinstance(pick, list) or not pick or len(set(pick)) != len(pick) or (len(pick) > 1 and not q["multi"])
                or any(type(i) is not int or not 0 <= i < len(q["options"]) for i in pick)):
            raise store.StoreError("Pick one of the options.")


def clean_text(text):
    if not isinstance(text, str) or not text.strip():
        raise store.StoreError("The answer is empty.")
    if CONTROL.search(text):
        raise store.StoreError("The answer has a control character.")
    return text.strip()


def started(text, questions):
    return "[✔]" in text or any(f"☒ {q['header']}" in text or re.search(re.escape(q["header"]) + r" ✔", text) for q in questions)


def shows(question):
    box = "[]" if question["multi"] else ""
    marks = [squash(f"{i}.{box}{o['label']}") for i, o in enumerate(question["options"], 1)]
    return lambda text: all(m in squash(text) for m in marks)


def fill_menu(address, questions, answers):
    hc("keys", address, "ctrl+end")
    for i, (q, a) in enumerate(zip(questions, answers)):
        text = wait_screen(address, shows(q))
        if text is None:
            raise store.StoreError(f"The pane does not show question {i + 1} as expected. {OPEN_PANE}")
        if i == 0 and started(text, questions):
            raise store.StoreError(f"Someone already started to answer in the pane. {OPEN_PANE}")
        if a.get("text") is not None:
            own = len(q["options"]) + 1
            hc("keys", address, str(own))
            if wait_screen(address, lambda t: f"❯{own}.Typesomething" in squash(t)) is None:
                raise store.StoreError(f"The pane did not open its text field. {OPEN_PANE}")
            hc("send", "--force", address, "--", clean_text(a["text"]))
        elif q["multi"]:
            for p in a["pick"]:
                hc("keys", address, str(p + 1))
            marks = [squash(f"{p + 1}.[✔]{q['options'][p]['label']}") for p in a["pick"]]
            if wait_screen(address, lambda t: all(m in squash(t) for m in marks) and t.count("[✔]") == len(marks)) is None:
                raise store.StoreError(f"The pane did not take each option. {OPEN_PANE}")
            hc("keys", address, "right")
        else:
            n = a["pick"][0]
            hc("keys", address, str(n + 1))
            if previews(q):
                here = squash(f"❯{n + 1}.{q['options'][n]['label']}")
                if wait_screen(address, lambda t: here in squash(t)) is None:
                    raise store.StoreError(f"The pane did not take the option. {OPEN_PANE}")
                hc("keys", address, "enter")
    if len(questions) > 1 or questions[0]["multi"]:
        if wait_screen(address, lambda t: "❯1.Submitanswers" in squash(t) or "❯Submit" in squash(t)) is None:
            raise store.StoreError(f"The pane did not show its Submit step. {OPEN_PANE}")
        hc("keys", address, "enter")


def bottom(address):
    text = screen(address)
    if "(ctrl+end)" not in text:
        return text
    hc("keys", address, "ctrl+end")
    return wait_screen(address, lambda t: "(ctrl+end)" not in t) or screen(address)


def plain(lines):
    rows = [re.sub(r"^ (│ ?)?", "", line).rstrip() for line in lines]
    return "\n".join(rows).strip("\n")


def dialog(text):
    lines = [line.rstrip() for line in text.split("\n")]
    first = max((i for i, line in enumerate(lines) if (m := OPTION.match(line)) and m[2] == "1"), default=None)
    if first is None:
        return None
    options, marked, at = [], 0, first
    while at < len(lines) and lines[at].strip() and not HINT.search(lines[at]) and not lines[at].startswith("─"):
        found = OPTION.match(lines[at])
        if found and int(found[2]) == len(options) + 1:
            options.append(found[3].strip())
            marked += bool(found[1])
        else:
            options[-1] += " " + lines[at].strip()
        at += 1
    if len(options) < 2 or marked != 1 or not any("esc to cancel" in line for line in lines[at:]):
        return None
    hidden = any(MORE.match(line) for line in lines[at:])
    top = None if hidden else max((i for i in range(first) if lines[i].startswith("─" * 10)), default=None)
    start = first
    while start > (0 if top is None else top + 1) and lines[start - 1].strip() and not lines[start - 1].startswith("╌"):
        start -= 1
    parts = [[]]
    for line in lines[0 if top is None else top + 1:start]:
        if line.startswith("╌" * 10):
            parts.append([])
        else:
            parts[-1].append(line)
    head = parts.pop(0) if top is not None else []
    reason = parts.pop() if len(parts) > 1 or top is None else []
    return {"head": re.sub(r" {3,}.*", "", plain(head)), "body": plain([line for part in parts for line in part]), "reason": " ".join(" ".join(line for line in plain(reason).split("\n") if not line.startswith("/permissions")).split()),
            "question": " ".join(plain(lines[start:first]).split()), "options": options, "cut": top is None}


def permit(address, pid, talk):
    text = bottom(address)
    found = dialog(text)
    if not found:
        return {"mode": "pane", "screen": text}
    part = squash(found["body"])
    fits = {c["id"]: c["command"] for c in talk(pid, "pending")
            if part and (squash(c["command"]).endswith(part) if found["cut"] else squash(c["command"]) == part)}
    tool = next(iter(fits)) if len(fits) == 1 else None
    seen = json.dumps([tool or found["body"], found["head"], found["question"], found["options"]])
    options = [{"label": o, "description": "", "preview": ""} for o in found["options"]]
    return {"mode": "permit", "id": hashlib.sha256(seen.encode()).hexdigest()[:24], "pid": pid,
            "head": found["head"], "body": fits[tool] if tool else found["body"], "reason": found["reason"], "cut": found["cut"] and not tool,
            "questions": [{"question": found["question"], "header": "", "multi": False, "options": options, "own": False}]}


def ask(address, talk):
    pane = hc_json("get", address)
    status = pane.get("status") or {}
    state, pid = status.get("state"), (pane.get("foreground") or {}).get("pid")
    if pane.get("state") != "live" or not pid:
        return {"mode": "pane", "why": "No agent runs in this pane."}
    if state == "working":
        return {"mode": "busy"}
    if state == "blocked" and status.get("kind") != "question":
        return {"why": status.get("msg") or "The pane shows a dialog.", **permit(address, str(pid), talk)}
    found = talk(str(pid))
    question = found["question"]
    if state == "blocked":
        if not question or question["answer"] is not None:
            return {"mode": "pane", "why": status.get("msg") or "The question is not in the conversation file.", "screen": bottom(address)}
        return {"mode": "menu", "id": question["id"], "questions": [{**q, "own": own_text(q)} for q in question["questions"]], "pid": str(pid)}
    if not found["said"]:
        return {"mode": "pane", "why": "The agent did not write a message yet.", "screen": screen(address)}
    return {"mode": "text", "id": found["said"]["id"], "said": found["said"]["text"], "pid": str(pid)}


def allow(address, talk, now, pick):
    hc("keys", address, str(pick + 1))
    end = time.monotonic() + CONFIRM
    while time.monotonic() < end:
        if ask(address, talk).get("id") != now["id"]:
            return {"got": now["questions"][0]["options"][pick]["label"]}
        time.sleep(0.5)
    raise store.StoreError(f"The pane still shows the question after {CONFIRM} seconds. {OPEN_PANE}")


def is_main(where):
    return (where or "").lower().endswith(" / main")


def main_pane(address):
    pane = hc_json("get", address)
    program = pane.get("foreground") or {}
    if pane.get("state") != "live" or not is_main((pane.get("labels") or {}).get("where")):
        raise store.StoreError("This main thread is closed, or its tab has a new name.")
    if program.get("name") != "claude" or not program.get("pid"):
        raise store.StoreError("No agent runs in this pane now.")
    return (pane.get("status") or {}).get("state"), str(program["pid"])


def say(address, text):
    text = clean_text(text)
    if main_pane(address)[0] == "blocked":
        raise store.StoreError("The agent asks a question now. Answer it first.")
    try:
        hc("send", address, "--", text)
    except subprocess.TimeoutExpired:
        raise store.StoreError("The pane did not take the message in time. Look at the pane before you send it again.")
    return {"got": text}


def answer(address, talk, seen, answers):
    now = ask(address, talk)
    if now.get("id") != seen:
        raise store.StoreError("The question changed. Read it again.")
    if now["mode"] == "text":
        if not isinstance(answers, list) or len(answers) != 1:
            raise store.StoreError("Send one text.")
        text = clean_text(answers[0].get("text"))
        hc("send", address, "--", text)
        return {"got": text}
    check(now["questions"], answers)
    if now["mode"] == "permit":
        return allow(address, talk, now, answers[0]["pick"][0])
    fill_menu(address, now["questions"], answers)
    end = time.monotonic() + CONFIRM
    while time.monotonic() < end:
        question = talk(now["pid"])["question"]
        if question and question["id"] != seen:
            return {"got": ""}
        if question and question["answer"] is not None:
            return {"got": question["answer"]}
        time.sleep(0.5)
    raise store.StoreError(f"The pane did not confirm the answer in {CONFIRM} seconds. Open the pane and look at it.")
