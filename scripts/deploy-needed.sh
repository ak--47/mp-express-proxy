#!/usr/bin/env bash
# Does a push need a deploy? CD (.github/workflows/ci.yml, job `changes`) runs this for each push to main.
#
#   scripts/deploy-needed.sh <before> <after>    prints deploy=true or deploy=false
#
# deploy=false only when every changed file is docs. The image never holds these files (.dockerignore is an allowlist).
# tests/unit/deploy-needed.test.js checks this list against the files that reach the image.
set -euo pipefail

DOCS='^([^/]+\.md|(docs|plans|memory-archive|\.claude|\.agents)/.*|\.ak-repo-setup\.json)$'

before="$1"
after="$2"

# A new branch or a force push: there is no earlier commit to compare with, so deploy.
if ! git cat-file -e "$before^{commit}" 2>/dev/null; then
  echo "no commit $before to compare with: deploy" >&2
  echo "deploy=true"
  exit 0
fi

# --no-renames lists both names of a moved file, so server.js moved into docs/ still counts as source.
# On its own line: a failed diff stops the script. It must never read as "only docs changed".
changed="$(git diff --name-only --no-renames "$before" "$after")"

# grep exits 1 when no line is left. Any other failure stops the script.
source="$(grep -vE "$DOCS" <<<"$changed" || [[ $? -eq 1 ]])"

if [[ -n "$changed" && -z "$source" ]]; then
  echo "only docs changed: no deploy" >&2
  echo "deploy=false"
else
  echo "deploy=true"
fi
