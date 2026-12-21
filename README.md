# Untyped Pyret elaborator

This handwritten Lean reference translates a subset of Static Pyret expressions into
Core and runs them with Static Pyret’s evaluator. It lets you inspect the generated
Core expression and its result without running type inference or `checkDAG`.

## Build and run

Use Bash, Git, tar, Make, Node.js with npm, and Elan with Lean and Lake on your
PATH. Tested on macOS with Node 26.15.0, npm 11.21.3 and Lean 4.36.0.
Other platforms and toolchain versions are unverified.

Run these commands from a fresh checkout.

```sh
bash scripts/prepare.sh
bash scripts/build-reference.sh
printf '%s\n' 'use static empty-context' '1 + (2 * 3)' | node src/run.cjs
printf '%s\n' 'use static context empty-context' '1 =~ 1.0000001' | node src/run.cjs
printf '%s\n' 'roughly-equal(1, 1.0000001)' | node src/run.cjs --no-prelude
```

Expect exact 7/1, false and true respectively. Each run prints a Core main
followed by a value and store. A failed run exits nonzero.

Setup fetches [pyret-lang at 1e07ac09](https://github.com/jpolitz/pyret-lang/tree/1e07ac09de8e0ad548d2c2dda4732e9346b63fcd)
into `pyret-lang/`. The build exports its `lang` tree into `.build/reference/`,
installs locked npm dependencies and builds the parsers and Lean modules.
Allow network access for GitHub, npm and any Elan toolchain download.
Third-party packages may emit deprecation warnings. The build refuses to
overwrite an existing cache. Reuse the build for subsequent runs.

## Source and evaluation

- Both `use static <source>` and `use static context <source>` work with
  `empty-context`. It binds only `nothing`. Literals and operators still work.
  Headerless input requires `--no-prelude` to select the global builtin subset.
  An explicit header takes precedence. Other contexts, imports and exports are unsupported.
- [The runner](src/run.cjs) parses stdin and checks well-formedness before
  encoding a small syntax tree. The [local patch](scripts/tuple-receiver.patch)
  makes that check visit tuple receivers, including in skipped branches.
- [The Lean reference](src/Reference.lean) decodes the tree, translates it
  with `translateProgram` and evaluates one module with `evalDAG` and 10,000
  fuel. Unsupported syntax and wrong builtin arity fail during translation,
  even in a skipped branch. Runtime errors such as division by zero arise only
  when the expression runs. The evaluator also distinguishes stuck and out-of-fuel results.

The subset covers exact and rough numbers, strings, Booleans, `nothing`,
direct builtin calls, arithmetic, comparisons, blocks, sequencing, `if`,
`ask`, `when`, short-circuit `and` and `or`, tuples and zero-based projection.
Empty input returns `nothing`. Empty nested blocks are invalid. Parenthesize
mixed operators. Arithmetic and ordering are numeric. Infix `=~` means
`equal-now` and can fail on rough numbers. Use `roughly-equal` for approximate
comparison. Bindings, general functions, objects, mutation and modules are outside this subset.

## Replay the checks

```sh
node tests/regression.cjs
node tests/regression.cjs --provisional
```

The verified baseline passed 114 default checks and 11 provisional observations.
The summaries count expected evaluator errors under `failures`. A passing suite
exits zero. The provisional group records current builtin names and aliases,
no-match errors, tuple bounds and equality behavior. These finite checks do
not prove agreement with the typed compiler or JavaScript backends.

Two known limitations of the shared Lean Core are a collision between U+10D800
and a lone UTF-16 high surrogate, and a zero result for
`num-sqrt(2 / num-expt(10, 620))`. Both affect the typed and untyped Lean paths.

[The surface inventory](docs/surface-coverage.csv) is a historical source audit of
[the earlier c8f1ea56 revision](https://github.com/jpolitz/pyret-lang/tree/c8f1ea5645944ced58d354e6f386204083bf15db/lang).
Its typed behavior and candidate translations describe that audit. Use the scope
above and the regression suite for current executable support.

See [third-party notices](THIRD_PARTY_NOTICES.md) for the upstream patch attribution.
