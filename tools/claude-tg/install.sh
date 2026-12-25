#!/usr/bin/env bash
set -euo pipefail
src="$(cd "$(dirname "$0")" && pwd)/claude-tg"
bin="${1:-$HOME/.local/bin}"
dest="$bin/claude-tg"
mkdir -p "$bin"
probe=$(mktemp -d)
touch "$probe/f"
if ln -s "$probe/f" "$probe/l" 2>/dev/null && [ -L "$probe/l" ]; then
  rm -rf "$probe"
  if [ ! -L "$dest" ] || [ "$(readlink "$dest")" != "$src" ]; then
    [ -e "$dest" ] && [ ! -L "$dest" ] && cp -a "$dest" "$dest.bak.$(date +%s)"
    ln -sfn "$src" "$dest"
    echo "linked $dest -> $src"
  fi
else
  rm -rf "$probe"
  body=$(printf '#!/usr/bin/env bash\nexec "%s" "$@"' "$src")
  if [ ! -f "$dest" ] || [ "$(cat "$dest")" != "$body" ]; then
    [ -e "$dest" ] && [ ! -L "$dest" ] && cp -a "$dest" "$dest.bak.$(date +%s)"
    rm -f "$dest"
    printf '%s\n' "$body" >"$dest"
    chmod +x "$dest"
    echo "wrapper $dest -> $src"
  fi
fi
env_file="${CLAUDE_TG_ENV:-$HOME/.config/claude-telegram/env}"
[ -r "$env_file" ] || echo "missing $env_file: copy env.example there, fill it in, and run chmod 600 on it"
