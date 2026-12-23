#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
pin=80bb4517f176bfb8837a70c2a2b12b90c34ff010
[[ $(git -C pyret-lang rev-parse HEAD) == "$pin" ]] || { echo "Wrong checkout revision" >&2; exit 1; }
mkdir -p .build
mkdir .build/reference
git -C pyret-lang archive "$pin" lang | tar -x -C .build/reference
cd .build/reference/lang
for dir in . src/ts-compiler src/js/static/lezer; do
  npm --prefix "$dir" ci --ignore-scripts --no-audit --no-fund
done
make build/ts-compiler/js/static-pyret-parser.js build/ts-compiler/js/static-lezer-parser.js
bash ../../../scripts/build-parser.sh
cd formal
lake build StaticPyret.Modules
