#!/usr/bin/env bash
# Claude Code status line.
#
# Mirrors the [directory] / [git_branch] / [git_status] look from
# ~/.config/starship.toml: cyan truncated path with the repo root shown
# distinctly (bold cyan, never truncated away), italic cyan branch, cyan
# status glyphs. Appends the active Claude Code model name and the
# remaining context percentage.
#
# starship.toml's git_status glyphs for staged/renamed/deleted/stashed are
# empty strings, and conflicted/up_to_date/modified are a bare space, so
# they render blank in the real prompt too. This script only reproduces
# the glyphs that are actually visible there: untracked, ahead, behind,
# diverged.
set -u

input=$(cat)

if [ -n "${1:-}" ] && [ -f "$1" ]; then
  printf '%s' "$input" | sh "$1"
fi

cwd=$(printf '%s' "$input" | jq -r '.workspace.current_dir // .cwd // empty')
[ -z "$cwd" ] && cwd="$PWD"

BOLD_CYAN=$'\033[1;36m'
CYAN=$'\033[36m'
ITALIC_CYAN=$'\033[3;36m'
DIM=$'\033[2m'
RESET=$'\033[0m'

# Prints the last N slash-separated segments of a path, prefixed with
# starship's truncation_symbol "…/" when segments were dropped.
truncate_tail() {
  local n=$1 path=$2
  path=${path#/}
  [ -z "$path" ] && return
  local IFS='/'
  read -r -a parts <<< "$path"
  local total=${#parts[@]}
  if [ "$total" -le "$n" ]; then
    printf '%s' "$path"
  else
    local tail=("${parts[@]: -$n}")
    printf '…/%s' "${tail[*]}"
  fi
}

git_top=$(git -C "$cwd" --no-optional-locks rev-parse --show-toplevel 2>/dev/null)

transcript=$(printf '%s' "$input" | jq -r '.transcript_path // empty')
start_git_dir=$(git -C "$cwd" --no-optional-locks rev-parse --absolute-git-dir 2>/dev/null)
start_common_dir=$(git -C "$cwd" --no-optional-locks rev-parse --path-format=absolute --git-common-dir 2>/dev/null)
if [ -n "$git_top" ] && [ "$start_git_dir" = "$start_common_dir" ] && [ -f "$transcript" ] && [ -z "$(printf '%s' "$input" | jq -r '.worktree.path // empty')" ]; then
  worktrees=$(git -C "$cwd" --no-optional-locks worktree list --porcelain 2>/dev/null | sed -n 's/^worktree //p')
  used_paths=$(tail -n 400 "$transcript" | jq -rR '
    fromjson? | select(.type == "assistant") | .message.content[]? | select(.type == "tool_use")
    | .input | (.file_path?, .path?, .notebook_path?, .command?) | strings
  ' 2>/dev/null | grep -oE '/[^[:space:]"'"'"'`;|&()<>]+')
  real_top=$(awk 'NR == FNR { wt[$0] = 1; next }
    { best = ""; for (w in wt) if (($0 == w || index($0, w "/") == 1) && length(w) > length(best)) best = w
      if (best != "") last = best }
    END { print last }' <(printf '%s\n' "$worktrees") <(printf '%s\n' "$used_paths"))
  if [ -n "$real_top" ] && [ -d "$real_top" ] && [ "$real_top" != "$git_top" ]; then
    cwd=$real_top
    git_top=$real_top
  fi
fi

# --- directory ---
if [ -n "$git_top" ]; then
  repo_name=$(basename "$git_top")
  rel=${cwd#"$git_top"}
  rel=${rel#/}
  if [ -z "$rel" ]; then
    dir_display="${BOLD_CYAN}${repo_name}${RESET} "
  else
    tail=$(truncate_tail 2 "$rel")
    dir_display="${BOLD_CYAN}${repo_name}/${RESET}${CYAN}${tail}${RESET} "
  fi
else
  # outside a repo, match starship and show $HOME as ~
  home_rel="$cwd"
  if [ "$cwd" = "$HOME" ]; then
    home_rel="~"
  elif [ "${cwd#"$HOME"/}" != "$cwd" ]; then
    home_rel="~/${cwd#"$HOME"/}"
  fi
  dir_display="${CYAN}$(truncate_tail 2 "$home_rel")${RESET} "
fi

# --- git branch ---
branch=""
if [ -n "$git_top" ]; then
  branch=$(git -C "$cwd" --no-optional-locks symbolic-ref --quiet --short HEAD 2>/dev/null)
  [ -z "$branch" ] && branch=$(git -C "$cwd" --no-optional-locks rev-parse --short HEAD 2>/dev/null)
fi
branch_display=""
[ -n "$branch" ] && branch_display="${ITALIC_CYAN}${branch}${RESET} "

# --- git status ---
status_display=""
if [ -n "$git_top" ]; then
  porcelain=$(git -C "$cwd" --no-optional-locks status --porcelain=v1 2>/dev/null)
  untracked=""
  printf '%s\n' "$porcelain" | grep -q '^??' && untracked="? "

  ahead=0
  behind=0
  counts=$(git -C "$cwd" --no-optional-locks rev-list --left-right --count 'HEAD...@{upstream}' 2>/dev/null)
  if [ -n "$counts" ]; then
    ahead=$(printf '%s' "$counts" | awk '{print $1+0}')
    behind=$(printf '%s' "$counts" | awk '{print $2+0}')
  fi

  ab=""
  if [ "$ahead" -gt 0 ] && [ "$behind" -gt 0 ]; then
    ab="⇕⇡${ahead}⇣${behind} "
  elif [ "$ahead" -gt 0 ]; then
    ab="⇡${ahead} "
  elif [ "$behind" -gt 0 ]; then
    ab="⇣${behind} "
  fi

  glyphs="${untracked}${ab}"
  [ -n "$glyphs" ] && status_display="${CYAN}${glyphs}${RESET}"
fi

# --- Claude Code segment: model name + remaining context percentage ---
model=$(printf '%s' "$input" | jq -r '.model.display_name // empty')
remaining=$(printf '%s' "$input" | jq -r '.context_window.remaining_percentage // empty')
session_name=$(printf '%s' "$input" | jq -r '.session_name // empty')
if [ -z "$session_name" ]; then
  session_id=$(printf '%s' "$input" | jq -r '.session_id // empty')
  [ -n "$session_id" ] && session_name=$(jq -r --arg id "$session_id" 'select(.sessionId == $id) | .name // empty' ~/.claude/sessions/*.json 2>/dev/null | head -1)
fi

cc_display=""
[ -n "$session_name" ] && cc_display="${BOLD_CYAN}${session_name}${RESET}${DIM}"
if [ -n "$model" ]; then
  if [ -n "$cc_display" ]; then
    cc_display="${cc_display} · ${model}"
  else
    cc_display="$model"
  fi
fi
if [ -n "$remaining" ]; then
  pct=$(awk -v r="$remaining" 'BEGIN{printf "%.0f", r}')
  if [ -n "$cc_display" ]; then
    cc_display="${cc_display} · ${pct}% left"
  else
    cc_display="${pct}% left"
  fi
fi

git_dir=""
common_dir=""
if [ -n "$git_top" ]; then
  git_dir=$(git -C "$cwd" --no-optional-locks rev-parse --absolute-git-dir 2>/dev/null)
  common_dir=$(git -C "$cwd" --no-optional-locks rev-parse --path-format=absolute --git-common-dir 2>/dev/null)
fi
own_branch=""
[ -n "$git_dir" ] && [ "$git_dir" != "$common_dir" ] && own_branch=1
[ -n "$(printf '%s' "$input" | jq -r '.worktree.path // empty')" ] && own_branch=1

branch_pr=""
branch_pr_state=""
branch_pr_kind=""
if [ "$cwd" = "$(printf '%s' "$input" | jq -r '.workspace.current_dir // .cwd // empty')" ]; then
  branch_pr=$(printf '%s' "$input" | jq -r '.pr.number // empty')
  branch_pr_state=$(printf '%s' "$input" | jq -r '.pr.review_state // empty')
  branch_pr_kind=$(printf '%s' "$input" | jq -r '.pr.kind // empty')
fi
if [ -z "$branch_pr" ] && [ -n "$branch" ] && [ -n "$git_top" ]; then
  pr_cache="${XDG_CACHE_HOME:-$HOME/.cache}/claude-session-namer/pr/$(printf '%s' "$git_top:$branch" | md5sum | cut -c1-16)"
  if [ ! -e "$pr_cache" ] || [ $(($(date +%s) - $(stat -c %Y "$pr_cache"))) -gt 300 ]; then
    mkdir -p "${pr_cache%/*}" && touch "$pr_cache"
    (cd "$git_top" && setsid sh -c 'n=$(gh pr view "$1" --json number,state -q "\"\(.number) \(.state)\"" 2>/dev/null); printf "%s" "$n" > "$2.tmp" && mv "$2.tmp" "$2"' _ "$branch" "$pr_cache" </dev/null >/dev/null 2>&1 &)
  fi
  [ -s "$pr_cache" ] && read -r branch_pr branch_pr_state <"$pr_cache"
fi

session_pr=""
sid=$(printf '%s' "$input" | jq -r '.session_id // empty')
if [ -n "$sid" ] && [ -f "$transcript" ] && [ -n "$git_top" ]; then
  session_pr_file="${XDG_CACHE_HOME:-$HOME/.cache}/claude-session-namer/$sid.pr"
  if [ ! -e "$session_pr_file" ] || [ "${session_pr_file%.pr}.issue" -nt "$session_pr_file" ] || { [ "$transcript" -nt "$session_pr_file" ] && [ $(($(date +%s) - $(stat -c %Y "$session_pr_file"))) -gt 60 ]; }; then
    (setsid bash "$HOME/.claude/session-pr.sh" "$sid" "$transcript" "$git_top" </dev/null >/dev/null 2>&1 &)
  fi
  [ -s "$session_pr_file" ] && session_pr=$(cat "$session_pr_file")
fi

pr_number=""
pr_kind=""
if [ -n "$own_branch" ] && [ -n "$branch_pr" ]; then
  pr_number=$branch_pr
  pr_kind=$branch_pr_kind
elif [ -n "$session_pr" ]; then
  pr_number=$session_pr
elif [ -n "$branch_pr" ]; then
  case "$branch_pr_state" in
    merged | MERGED | CLOSED) ;;
    *) pr_number=$branch_pr; pr_kind=$branch_pr_kind ;;
  esac
fi

pr_display=""
pr_label=""
if [ -n "$pr_number" ]; then
  if [ "$pr_kind" = "mr" ]; then
    pr_label="MR !${pr_number}"
  else
    pr_label="PR #${pr_number}"
  fi
  pr_display="${BOLD_CYAN}${pr_label}${RESET} "
fi

worktree_display=""
worktree_path=$(printf '%s' "$input" | jq -r '.worktree.path // empty')
[ -z "$worktree_path" ] && [ -n "$own_branch" ] && worktree_path="$git_top"
if [ -n "$worktree_path" ]; then
  case "$worktree_path" in
    "$HOME"/*) worktree_path="~/${worktree_path#"$HOME"/}" ;;
  esac
  worktree_display="${DIM}wt:${worktree_path}${RESET} "
fi

summary_display=""
if [ -n "$sid" ] && [ -f "$transcript" ]; then
  summary_file="${XDG_CACHE_HOME:-$HOME/.cache}/claude-session-namer/$sid.summary"
  now=$(date +%s)
  if [ ! -e "$summary_file" ] || { [ "$transcript" -nt "$summary_file" ] && [ $((now - $(stat -c %Y "$summary_file"))) -gt 300 ]; }; then
    (setsid bash "$HOME/.claude/session-summary.sh" "$sid" "$transcript" </dev/null >/dev/null 2>&1 &)
  fi
  if [ -s "$summary_file" ]; then
    pr_tag=${pr_label:-no PR}
    issue_key=$(cat "${summary_file%.summary}.issue" 2>/dev/null)
    [ -n "$issue_key" ] && pr_tag="${pr_tag} · ${issue_key}"
    summary_display=$'\033[93m'"↳ ${pr_tag} · $(cat "$summary_file")${RESET}"
  fi
fi

line="${dir_display}${branch_display}${pr_display}${status_display}${worktree_display}"
line="${line% }"
[ -n "$cc_display" ] && line="${line}  ${DIM}${cc_display}${RESET}"

printf '%s\n' "$line"
if command -v dispatch-statusline >/dev/null 2>&1; then
  dispatch_display=$(dispatch-statusline 2>/dev/null)
  [ -n "$dispatch_display" ] && printf '%s\n' "$dispatch_display"
fi
if [ -n "$summary_display" ]; then
  printf '%s\n' "$summary_display"
fi
