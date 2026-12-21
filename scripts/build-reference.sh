#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
pin=1e07ac09de8e0ad548d2c2dda4732e9346b63fcd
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
