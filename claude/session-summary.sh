#!/usr/bin/env bash
set -u

session_id=$1
transcript=$2
state_dir="${XDG_CACHE_HOME:-$HOME/.cache}/claude-session-namer"
summary_file="$state_dir/$session_id.summary"
lock_dir="$state_dir/$session_id.summary.lock"
log_file="$state_dir/namer.log"

mkdir -p "$state_dir" 2>/dev/null || exit 0
[ -f "$transcript" ] || exit 0

if [ -d "$lock_dir" ] && [ $(($(date +%s) - $(stat -c %Y "$lock_dir"))) -gt 180 ]; then
  rmdir "$lock_dir" 2>/dev/null
fi
mkdir "$lock_dir" 2>/dev/null || exit 0
trap 'rmdir "$lock_dir" 2>/dev/null' EXIT

all_prompts=$(jq -rR '
  fromjson? | select(.type == "user" and (.isMeta | not))
  | .message.content
  | if type == "string" then . else (map(select(.type == "text") | .text) | join(" ")) end
  | select(length > 0 and (startswith("<") | not) and (startswith("/") | not) and (startswith("This session is being continued") | not))
  | gsub("\\s+"; " ")
' "$transcript" 2>/dev/null)
[ -z "$all_prompts" ] && exit 0
first_prompt=$(printf '%s\n' "$all_prompts" | head -n 1 | cut -c1-1500)
recent_prompts=$(printf '%s\n' "$all_prompts" | tail -n +2 | tail -n 4 | cut -c1-300)

last_reply=$(jq -rR '
  fromjson? | select(.type == "assistant")
  | .message.content[]? | select(.type == "text") | .text
  | gsub("\\s+"; " ") | .[0:600]
' "$transcript" 2>/dev/null | tail -n 1)

issue_file="$state_dir/$session_id.issue"
issue=$(cat "$issue_file" 2>/dev/null)
if [ -z "$issue" ]; then
  issue=$(printf '%s\n' "$all_prompts" | grep -oiP 'linear\.app/[\w-]+/issue/\K[a-z]{2,6}-[0-9]+' | head -1 | tr '[:lower:]' '[:upper:]')
  [ -n "$issue" ] && printf '%s' "$issue" >"$issue_file"
fi
name=$(cat "$state_dir/$session_id.auto" 2>/dev/null)

ask="You write a status line for one coding session. Read the session below.

First request (the task):
$first_prompt

Session name: ${name:-unknown}
Issue: ${issue:-none}

Later requests, oldest first:
${recent_prompts:-none}

Latest assistant reply:
$last_reply

Now write ONE line that says what task or issue this session works on and the overall state of that task. Describe the whole task, not the latest step, question, prompt, or tool. If the later requests moved to a different task, describe the new task.
Rules: max 64 characters. Simple English. No ticket ids such as ABC-123. No PR numbers. No quotes. No trailing period.
Good: Let users buy with a percent of USDC balance, fix waits for push
Good: Based wallet PnL, team decided scope, live check running
Bad: Copying research reports to a folder
Reply with the line only."

started=$(date +%s)
if ! raw=$(cd "$state_dir" && printf '%s' "$ask" | timeout 90 env -u CLAUDE_CODE_OAUTH_TOKEN CLAUDE_SESSION_NAMER=1 \
  claude -p --setting-sources local --no-session-persistence --strict-mcp-config --model haiku 2>>"$log_file"); then
  printf '%s session_summary.failed session=%s error=claude_exit duration_s=%s\n' "$(date -Is)" "$session_id" "$(($(date +%s) - started))" >>"$log_file"
  touch "$summary_file"
  exit 0
fi

line=$(printf '%s' "$raw" | tr -s '[:space:]' ' ' | sed -E "s/\b${issue:-NO-ISSUE-KEY}\b:? ?//gI"'; s/^ +//; s/ +$//; s/^"(.*)"$/\1/' | cut -c1-90)
[ -z "$line" ] && exit 0
printf '%s' "$line" >"$summary_file.tmp" && mv "$summary_file.tmp" "$summary_file"
printf '%s session_summary.ready session=%s duration_s=%s\n' "$(date -Is)" "$session_id" "$(($(date +%s) - started))" >>"$log_file"
