#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
fix="$PWD/scripts/tuple-receiver.patch"
cd .build/reference/lang

# Visit the projection receiver in the original context, only for the untyped elaborator build.
git apply --no-index "$fix"
trap 'git apply --no-index -R "$fix"' EXIT
(cd src/ts-compiler && node_modules/.bin/tsc --target ES2020 --module commonjs \
  --skipLibCheck --rootDir src --outDir ../../build/ts-compiler src/static/parse.ts src/well-formed.ts)
