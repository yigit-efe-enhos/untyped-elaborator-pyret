#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ ! -d .build/reference ]]; then
  if ! (bash scripts/prepare.sh && bash scripts/build-reference.sh); then
    echo "All paths not run. Untyped elaborator setup failed." >&2
    exit 1
  fi
fi
if [[ ! -d .build/reference/lang/formal ]]; then
  echo "All paths not run. Untyped elaborator build is incomplete." >&2
  exit 1
fi

# Preserve the untyped elaborator’s parser and its tuple-receiver patch. Compile the
# original TypeScript separately for the two typed paths.
cd .build/reference/lang
mkdir -p build/phaseA/js comparison
export ordinary=ready typed=ready core=ready
make phaseA-deps build/bundled-node-deps.js >comparison/ordinary.log 2>&1 || ordinary=unavailable
src/ts-compiler/node_modules/.bin/tsc -p src/ts-compiler --outDir comparison/ts-compiler \
  >comparison/typed.log 2>&1 || typed=unavailable
(cd formal && lake build sp-cli) >comparison/core.log 2>&1 || core=unavailable
node ../../../corpus/run.cjs "$@"
