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
    return not question["multi"] and not previews(question)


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


def ask(address, talk):
    pane = hc_json("get", address)
    status = pane.get("status") or {}
    state, pid = status.get("state"), (pane.get("foreground") or {}).get("pid")
    if pane.get("state") != "live" or not pid:
        return {"mode": "pane", "why": "No agent runs in this pane."}
    if state == "working":
        return {"mode": "busy"}
    if state == "blocked" and status.get("kind") != "question":
        return {"mode": "pane", "why": status.get("msg") or "The pane shows a dialog.", "screen": screen(address)}
    found = talk(str(pid))
    question = found["question"]
    if state == "blocked":
        if not question or question["answer"] is not None:
            return {"mode": "pane", "why": status.get("msg") or "The question is not in the conversation file.", "screen": screen(address)}
        return {"mode": "menu", "id": question["id"], "questions": [{**q, "own": own_text(q)} for q in question["questions"]], "pid": str(pid)}
    if not found["said"]:
        return {"mode": "pane", "why": "The agent did not write a message yet.", "screen": screen(address)}
    return {"mode": "text", "id": found["said"]["id"], "said": found["said"]["text"], "pid": str(pid)}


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
