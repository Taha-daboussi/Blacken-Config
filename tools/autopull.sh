#!/usr/bin/env bash
set -uo pipefail
repo="$(cd "$(dirname "$0")/.." && pwd)"
state=${XDG_STATE_HOME:-$HOME/.local/state}/dispatch
err=$state/sync-error-skill
bin=${DISPATCH_BIN_DIR:-$HOME/.local/bin}
mkdir -p "$state"
cd "$repo"

fail() {
  printf 'blacken-config autopull: %s\n' "$1" | tee "$err" >&2
  command -v notify-send >/dev/null && notify-send -u critical "blacken-config autopull" "$1" 2>/dev/null
  exit 1
}

[[ -d .git/rebase-merge || -d .git/rebase-apply ]] && fail "a rebase is open in $repo; finish or abort it by hand"
[[ -z $(git status --porcelain --untracked-files=no) ]] || fail "$repo has changes that are not committed; commit or push them first"
git fetch -q origin || fail "git fetch failed in $repo (network?)"
branch=$(git rev-parse --abbrev-ref HEAD)
if ! out=$(git rebase -q "origin/$branch" 2>&1); then
  files=$(git diff --name-only --diff-filter=U | sort -u | tr '\n' ' ')
  [[ -d .git/rebase-merge || -d .git/rebase-apply ]] && git rebase --abort
  [[ -n $files ]] && why="conflict in $files" || why=$(tail -n1 <<<"$out")
  fail "rebase on origin/$branch failed in $repo: $why; the local commits stay, fix them by hand"
fi

config_sync=0
if git -C "${XDG_CONFIG_HOME:-$HOME/.config}/dispatch" remote get-url origin >/dev/null 2>&1; then
  ./workflows/dispatch/bin/dispatch-config-sync || config_sync=$?
fi

out=$(./workflows/dispatch/install.sh --no-hook 2>&1) || fail "workflows/dispatch/install.sh failed: $(tail -n1 <<<"$out")"
grep -E '^(linked|backup|junction|wrapper|copied):' <<<"$out"
out=$(./tools/claude-tg/install.sh "$bin" 2>&1) || fail "tools/claude-tg/install.sh failed: $(tail -n1 <<<"$out")"
rm -f "$err"
exit "$config_sync"
