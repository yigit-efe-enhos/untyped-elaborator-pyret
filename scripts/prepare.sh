#!/usr/bin/env bash
# Run from the extracted folder with bash scripts/prepare.sh. Compatible with macOS Bash.
set -euo pipefail
cd "$(dirname "$0")/.."
revision=80bb4517f176bfb8837a70c2a2b12b90c34ff010
url=https://github.com/jpolitz/pyret-lang.git
dest=pyret-lang
printf 'Project folder: %s\n' "$(pwd -P)"
for tool in git node elan lean lake; do
  if command -v "$tool" >/dev/null 2>&1; then
    printf '%s: %s\n' "$tool" "$(command -v "$tool")"
  else
    printf '%s: unavailable on this PATH\n' "$tool"
  fi
done
if ! command -v git >/dev/null 2>&1; then
  printf 'Git is required to prepare a checkout. No changes made.\n' >&2
  exit 1
fi
if [[ -e "$dest" || -L "$dest" ]]; then
  if [[ ! -L "$dest" && -d "$dest/.git" ]] && [[ "$(git -C "$dest" rev-parse HEAD)" == "$revision" ]]; then
    printf 'Checkout already at %s. Existing files left intact.\n' "$revision"
    exit 0
  fi
  printf 'Existing path left intact: %s. Inspect it before choosing a location.\n' "$dest" >&2
  exit 2
fi

stage="$(mktemp -d "./.pyret-fetch.XXXXXXXX")"
printf 'Fetching upstream into %s. If the fetch fails, existing folders stay untouched.\n' "$stage"
git init --quiet "$stage"
git -C "$stage" remote add origin "$url"
git -C "$stage" fetch --quiet --no-tags --depth=1 origin "$revision"
[[ "$(git -C "$stage" rev-parse FETCH_HEAD)" == "$revision" ]]
git -C "$stage" checkout --quiet -b untyped-elaborator "$revision"
for p in lang/src/ts-compiler/src/static/infer.ts lang/formal/StaticPyret/Modules.lean lang/formal/lean-toolchain; do
  test -f "$stage/$p" || { printf 'Source tree missing %s\n' "$p" >&2; exit 3; }
done
if [[ -e "$dest" || -L "$dest" ]]; then
  printf 'Destination appeared during setup. New checkout left at %s.\n' "$stage" >&2
  exit 2
fi
mv "$stage" "$dest"
printf 'Local checkout: %s/%s\n' "$(pwd -P)" "$dest"
git -C "$dest" rev-parse HEAD
printf 'Toolchain specified by upstream: '
cat "$dest/lang/formal/lean-toolchain"
printf '\n'
