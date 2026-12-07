#!/bin/bash
# PostToolUse hook (Edit|Write|MultiEdit): lint the edited JS/TS file with oxlint.
# Exit 2 sends oxlint's output back to Claude; any other failure surfaces as a hook error.
set -euo pipefail

file=$(node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{process.stdout.write(JSON.parse(s).tool_input?.file_path ?? "")})')

case "$file" in
	*.js|*.mjs|*.cjs|*.ts|*.mts|*.cts|*.jsx|*.tsx) ;;
	*) exit 0 ;;
esac

cd "$CLAUDE_PROJECT_DIR"
# `npx --no --` never downloads; a file that oxlint.config.mts ignores is not an error.
if ! out=$(npx --no -- oxlint --no-error-on-unmatched-pattern "$file" 2>&1); then
	printf '%s\n' "$out" >&2
	exit 2
fi
