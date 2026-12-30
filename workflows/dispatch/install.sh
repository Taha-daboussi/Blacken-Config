#!/usr/bin/env bash
set -euo pipefail
src="$(cd "$(dirname "$0")" && pwd)"
stamp="$(date +%s)"
bin="${DISPATCH_BIN_DIR:-$HOME/.local/bin}"
cfg=${CLAUDE_CONFIG_DIR:-$HOME/.claude}
skills="$cfg/skills"
agents="$cfg/agents"
hooks="$cfg/hooks"
config="${XDG_CONFIG_HOME:-$HOME/.config}/dispatch"
backups="${XDG_STATE_HOME:-$HOME/.local/state}/dispatch/install-backup/$stamp"
settings="$cfg/settings.json"
add_hook=1
for a in "$@"; do
  case $a in
    --no-hook) add_hook= ;;
    -h|--help) echo "install.sh [--no-hook]: link the dispatch skill, agents and scripts into $bin (DISPATCH_BIN_DIR) and $cfg; --no-hook does not add the dispatch-context and dispatch-handoff SessionStart hooks to $settings"; exit 0 ;;
    *) echo "install.sh: unknown argument $a" >&2; exit 2 ;;
  esac
done

need=()
for t in git jq claude; do command -v "$t" >/dev/null || need+=("$t"); done
if ! { command -v hc >/dev/null && command -v herdr-app >/dev/null; } && ! command -v tmux >/dev/null; then
  need+=("herdr-app (hc) or tmux")
fi
if [ ${#need[@]} -gt 0 ]; then
  echo "install.sh: required tools are missing: ${need[*]}. Install them, then run this again." >&2
  exit 1
fi

probe=$(mktemp -d)
touch "$probe/f"
if ln -s "$probe/f" "$probe/l" 2>/dev/null && [ -L "$probe/l" ]; then can_link=1; else can_link=; fi
rm -rf "$probe"

wrapper() {
  local target=$1
  case $target in "$HOME"/*) target="\$HOME${target#"$HOME"}" ;; esac
  printf '#!/usr/bin/env bash\n'
  if [[ $target == */dispatch-ui-run && $OSTYPE == msys* ]]; then
    # Git Bash can run python3 even when uv cannot traverse a Windows Python junction.
    cat <<'UV'
if [[ -z ${UV_PYTHON:-} ]] && command -v python3 >/dev/null; then
  python_path=$(python3 -c 'import sys; print(sys.executable)' 2>/dev/null) && export UV_PYTHON=${python_path%$'\r'}
fi
UV
  fi
  printf 'exec "%s" "$@"\n' "$target"
}

backup_old() {
  local path=$1
  if [ -e "$path" ] || [ -L "$path" ]; then
    mkdir -p "$backups"
    mv "$path" "$backups/$(basename "$path")"
    echo "backup: $backups/$(basename "$path")"
  fi
}

link() {
  local target=$1 path=$2
  if [ -L "$path" ] && [ "$(readlink "$path")" = "$target" ]; then return; fi
  if [ -n "$can_link" ]; then
    backup_old "$path"
    ln -s "$target" "$path"
    echo "linked: $path -> $target"
  elif [ -d "$target" ]; then
    backup_old "$path"
    MSYS2_ARG_CONV_EXCL='*' cmd /c mklink /J "$(cygpath -w "$path")" "$(cygpath -w "$target")" >/dev/null
    echo "junction: $path -> $target"
  elif [ -x "$target" ]; then
    [ -f "$path" ] && [ "$(cat "$path")" = "$(wrapper "$target")" ] && return
    backup_old "$path"
    wrapper "$target" >"$path"
    chmod +x "$path"
    echo "wrapper: $path -> $target"
  else
    cmp -s "$target" "$path" && return
    backup_old "$path"
    cp "$target" "$path"
    echo "copied: $path <- $target"
  fi
}

mkdir -p "$bin" "$skills" "$agents" "$hooks" "$config"
chmod 700 "$config"
link "$src/skill" "$skills/dispatch"
for s in grilling domain-modeling grill-with-docs; do link "$src/skills/$s" "$skills/$s"; done
for f in "$src"/agents/*.md; do link "$f" "$agents/$(basename "$f")"; done
for f in "$src"/bin/*; do link "$f" "$bin/$(basename "$f")"; done
link "$src/statusline/dispatch-segment.sh" "$bin/dispatch-statusline"
link "$src/hooks/dispatch-main.sh" "$hooks/dispatch-main.sh"
[ -f "$config/global/CLAUDE.md" ] && link "$config/global/CLAUDE.md" "$cfg/CLAUDE.md"
[ -f "$config/global/REVIEW.md" ] && link "$config/global/REVIEW.md" "$cfg/REVIEW.md"

optional=(
  "gh:PRs, reviews and feedback tasks"
  "python3:dispatch-stats and dispatch-ui-diff"
  "magick:the pixel diff of the UI e2e"
  "tesseract:the OCR text of the UI e2e"
  "blood-browser:public research and functional guest checks (see README.md)"
  "browser-harness:the web UI e2e (or the tool that test-env.md names)"
  "uv:dispatch-ui-run, the script runner of the UI e2e (it also needs chromium or google-chrome)"
  "agent-browser:the UI e2e of a repo with UI runner: script"
  "claude-tg:the ping when a pane waits for you (tools/claude-tg/install.sh)"
  "timeout:the time limit of the gate and the tests"
  "flock:the start lock (without it, dispatch uses a mkdir lock)"
)
for o in "${optional[@]}"; do
  command -v "${o%%:*}" >/dev/null || echo "optional tool missing: ${o%%:*} (needed for ${o#*:})"
done
if command -v hc >/dev/null && command -v herdr-app >/dev/null; then
  echo "runner: herdr$(command -v tmux >/dev/null && echo ", and tmux when the dispatcher is not in herdr")"
else
  echo "runner: tmux (herdr-app is not installed). Each task opens a window in the tmux session \"dispatch\": tmux attach -t dispatch"
fi

session_hook() {
  local name=$1 with=$2 without=$3 cmd tmp
  cmd=$bin/$name
  case $cmd in "$HOME"/*) cmd="\$HOME${cmd#"$HOME"}" ;; esac
  cmd="\"$cmd\""
  if [ -e "$settings" ] && jq -e --arg n "$name" '[.hooks.SessionStart[]?.hooks[]?.command // empty] | any(contains($n))' "$settings" >/dev/null; then
    return 0
  fi
  if [ -z "$add_hook" ]; then
    echo "hook: not added (--no-hook). Without the $name SessionStart hook, $without"
    return 0
  fi
  if [ ! -e "$settings" ]; then
    mkdir -p "$(dirname "$settings")"
    echo '{}' >"$settings"
  elif [ ! -e "$backups/settings.json" ]; then
    mkdir -p "$backups"
    cp "$settings" "$backups/settings.json"
  fi
  tmp=$(mktemp)
  jq --arg c "$cmd" '.hooks.SessionStart = ((.hooks.SessionStart // []) + [{hooks: [{type: "command", command: $c, timeout: 10}]}])' "$settings" >"$tmp"
  jq -e '.hooks.SessionStart' "$tmp" >/dev/null
  cat "$tmp" >"$settings"
  rm "$tmp"
  echo "hook: added the $name SessionStart hook to $settings$([ -e "$backups/settings.json" ] && echo " (backup: $backups/settings.json)"). $with"
}
session_hook dispatch-context "Each session of a repo now loads its BLACKFILE index." "sessions outside dispatch do not load the BLACKFILE index."
session_hook dispatch-handoff "Each task pane now gets its handoff.md back after a compaction." "a task pane does not get its handoff.md back after a compaction."

if ! jq -e '[.hooks.SessionStart[]?.hooks[]?.command] | any(test("dispatch-main.sh"))' "$settings" >/dev/null 2>&1; then
  echo "Optional: to make each herdr session a dispatcher, add this SessionStart hook to ~/.claude/settings.json:"
  echo '  {"hooks": {"SessionStart": [{"hooks": [{"type": "command", "command": "bash \"$HOME/.claude/hooks/dispatch-main.sh\""}]}]}}'
fi
echo "Footer: make your Claude status line command print the output of \`dispatch-statusline\` (it reads DISPATCH_TERM or HC_TERMINAL_ID)."
for old in "$config"/overlays/*.md; do
  [ -e "$old" ] || continue
  r=$(basename "$old" .md)
  [ -e "$config/$r/BLACKFILE.md" ] || echo "Old overlay without BLACKFILE.md: $old. Run: dispatch --type init --name init (in that repo)."
done
echo "Project files: $config/<name>/BLACKFILE.md (an index) + chunks next to it (templates: $src/skill/templates/blackfile/)"
