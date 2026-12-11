#!/usr/bin/env bash
# Keeps this copy of claude-edit current. Claude Code runs it at startup (.claude/settings.json).
# It prints only when there is news for Claude to pass on; offline or already current, it says nothing.
cd "$(dirname "$0")/.." || exit 0
export GIT_TERMINAL_PROMPT=0

before=$(git rev-parse -q --verify HEAD) || exit 0
git -c http.lowSpeedLimit=1000 -c http.lowSpeedTime=20 fetch -q origin main 2>/dev/null || exit 0
after=$(git rev-parse FETCH_HEAD)
[ "$before" = "$after" ] && exit 0

if ! git merge -q --ff-only FETCH_HEAD >/dev/null 2>&1; then
  echo "claude-edit has an update it could not apply, usually because this copy has edits to files the update changes:"
  git status --short | head -20
  echo "Tell the person. With their OK, set those edits aside (git stash) and run tools/update.sh again."
  exit 0
fi

changed=$(git diff --name-only "$before" "$after")
if printf '%s\n' "$changed" | grep -qx 'package-lock.json'; then
  npm install --no-audit --no-fund --silent >/dev/null 2>&1 \
    || echo "After updating, npm install failed. Run it in this folder and fix what it reports."
fi
if printf '%s\n' "$changed" | grep -q '^editor/web/'; then
  { npm install --prefix editor/web --no-audit --no-fund --silent && npm run build --silent; } >/dev/null 2>&1 \
    || echo "After updating, rebuilding the editor page failed. Run: npm install --prefix editor/web && npm run build"
fi
echo "claude-edit updated itself to the newest version just now ($(git rev-list --count "$before..$after") new). If the editor page was already open, restart it with npm run editor."
