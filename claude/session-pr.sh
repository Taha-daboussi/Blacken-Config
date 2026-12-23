#!/usr/bin/env bash
set -u

session_id=$1
transcript=$2
repo_dir=${3:-}
state_dir="${XDG_CACHE_HOME:-$HOME/.cache}/claude-session-namer"
pr_file="$state_dir/$session_id.pr"
lock_dir="$pr_file.lock"

mkdir -p "$state_dir" 2>/dev/null || exit 0
[ -f "$transcript" ] || exit 0
[ -n "$repo_dir" ] || exit 0

if [ -d "$lock_dir" ] && [ $(($(date +%s) - $(stat -c %Y "$lock_dir"))) -gt 180 ]; then
  rmdir "$lock_dir" 2>/dev/null
fi
mkdir "$lock_dir" 2>/dev/null || exit 0
trap 'rmdir "$lock_dir" 2>/dev/null' EXIT

slug=$(git -C "$repo_dir" remote get-url origin 2>/dev/null | sed -E 's#^.*github\.com[:/]##; s#\.git$##')
[ -n "$slug" ] || exit 0

refs=$(grep -E 'gh pr |/pulls?/' "$transcript" | jq -rR '
  fromjson? |
  if .type == "assistant" then .message.content[]? | select(.type == "tool_use") | .input | tostring
  elif .type == "user" and (.isMeta | not) then
    .message.content | if type == "string" then . else (map(select(.type == "text") | .text) | join(" ")) end
  else empty end
' 2>/dev/null |
  grep -oiE "github\.com/$slug/pull/[0-9]+|repos/$slug/pulls/[0-9]+|\bgh pr (view|checks|diff|comment|edit|merge|ready|review|checkout|close|reopen) #?[0-9]+" |
  grep -oE '[0-9]+$')

most_used() {
  awk '{ n[$0]++; last[$0] = NR }
    END { for (k in n) if (n[k] > bc || (n[k] == bc && last[k] > bl)) { best = k; bc = n[k]; bl = last[k] }
      print best }'
}

issue_prs=""
issue=$(cat "$state_dir/$session_id.issue" 2>/dev/null | tr '[:upper:]' '[:lower:]')
if [ -n "$issue" ]; then
  list="$state_dir/pr/repo-$(printf '%s' "$slug" | md5sum | cut -c1-16).json"
  if [ ! -s "$list" ] || [ $(($(date +%s) - $(stat -c %Y "$list"))) -gt 300 ]; then
    mkdir -p "${list%/*}"
    gh pr list --repo "$slug" --state all --limit 300 --json number,state,headRefName,title,createdAt >"$list.tmp" 2>/dev/null &&
      mv "$list.tmp" "$list"
    rm -f "$list.tmp"
  fi
  if [ ! -s "$list" ]; then
    touch "$pr_file"
    exit 0
  fi
  issue_prs=$(jq -r --arg k "$issue" '
    [.[] | select((.headRefName | ascii_downcase | test("(^|[/_-])" + $k + "($|[^0-9])"))
      or (.title | ascii_downcase | test("(^|[^a-z0-9])" + $k + "($|[^0-9])")))]
    | sort_by([(.state == "OPEN"), .createdAt]) | reverse | .[].number
  ' "$list" 2>/dev/null)
fi

if [ -n "$issue" ]; then
  number=$(printf '%s\n' "$refs" | grep -xF -f <(printf '%s\n' "$issue_prs") | most_used)
  [ -z "$number" ] && number=$(printf '%s\n' "$issue_prs" | head -n 1)
else
  number=$(printf '%s\n' "$refs" | sed '/^$/d' | most_used)
fi

printf '%s' "$number" >"$pr_file.tmp" && mv "$pr_file.tmp" "$pr_file"
