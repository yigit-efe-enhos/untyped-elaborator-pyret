# Untyped Pyret elaborator

This untyped elaborator written in Lean translates a subset of Static Pyret expressions into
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

## Open the project in VS Code

On a fresh checkout, run both setup scripts above first. The root Lake
project depends on the local package in `.build/reference/lang/formal`,
which the build script creates. If the build already exists, reuse it.
The root `lean-toolchain` pins Lean 4.36.0 for this project.

Open the repository folder in VS Code with the Lean 4 extension, then open
`src/Reference.lean`. If the file was open before setup, run **Restart Server**
under **Lean 4: Server** in the Command Palette. If VS Code still shows the
old toolchain, run **Developer: Reload Window** in this project window.

To check the same imports from the repository root, run

```sh
lean --version
lake env lean src/Reference.lean
```

## Source and evaluation

- Both `use static <source>` and `use static context <source>` work with
  `empty-context`. An unbound `nothing` evaluates to the literal. A local
  binding named `nothing` is allowed here. Global mode requires `shadow`.
  Headerless input requires `--no-prelude` to select the global builtin subset.
  An explicit header takes precedence. Other contexts, imports and exports are unsupported.
- [The runner](src/run.cjs) parses stdin and checks well-formedness before
  encoding a small syntax tree. The [local patch](scripts/tuple-receiver.patch)
  makes that check visit tuple receivers, including in skipped branches.
- [The untyped elaborator](src/Reference.lean) decodes the tree, translates it
  with `translateProgram` and evaluates one module with `evalDAG` and 10,000
  fuel. Unsupported syntax and wrong direct builtin arity fail before evaluation,
  even in a skipped branch. Runtime errors such as division by zero arise only
  when the expression runs. The evaluator also distinguishes stuck and out-of-fuel results.

The subset covers exact and rough numbers, strings, Booleans, `nothing`,
direct builtin calls, arithmetic, comparisons, blocks, sequencing, `if`,
`ask`, `when`, short-circuit `and` and `or`, tuples and zero-based projection.
Empty input returns `nothing`. Empty nested blocks are invalid. Parenthesize
mixed operators. Arithmetic and ordering are numeric. Infix `=~` means
`equal-now` and can fail on rough numbers. Use `roughly-equal` for approximate
comparison.

## Bindings and calls

```pyret
use static empty-context
x = 7
fun subtract(y): x - y end
block:
  shadow x = 100
  subtract(2)
end
```

This returns 5. A sequential initializer sees earlier bindings. A closure keeps
the bindings visible where it was defined. Use `shadow` to reuse a visible
name, including a builtin. The same scope rules apply to `let` expressions.
A final top-level binding yields `nothing`.

- Use `lam` for anonymous functions. Adjacent `fun` and `rec` declarations
  form a group. A sequential binding ends it. The first declaration of each
  name is visible throughout the group until a later `shadow` initializer
  finishes. Closures keep the slots visible at their definition.
- This shadow rule provisionally follows pinned Static. With `rec a = lam(): 1 end`,
  then `rec f = lam(): a() end`, then `rec shadow a = lam(): 2 end`,
  calling `f()` returns 1 here and in Static. Ordinary Pyret returned 2.
  The intended language rule remains open.
- Lambda-only groups use Core `letrec`. Other groups allocate private slots,
  then initialize them once in source order. An early read reports
  `uninitialized`. A self-reference in a local statement initializer also
  gets a recursive slot. During initialization, a nested binding may use
  the same name. Once initialization finishes, reusing that name requires
  `shadow`. This exception excludes top-level bindings and explicit `let`
  expressions. Ordinary Pyret rejects the implicit self-reference as unbound.
- Explicit `letrec` rejects duplicate names. In empty context it requires
  lambda initializers. Global mode also supports value `letrec`, where an
  early read reports `userRaise`. The untyped elaborator compares error categories
  and does not construct the full runtime error object.
- Tuple patterns in bindings and parameters project from one shared value.
  Nested patterns, `as` and discarded fields work. Missing projections get
  stuck. Extra tuple fields go unchecked by the untyped translation.
- `left ^ right` calls `right(left)`, evaluating the target first. A call
  evaluates its arguments once from left to right. A computed non-function
  or arity mismatch gets stuck in Core. Direct primitive calls retain their
  translation-time arity checks.
- Supported primitives can be passed as values. The `within` family checks
  its tolerance when constructing a comparator. Each `_` placeholder in
  an application, binary operation or tuple projection introduces a parameter.
  For example, `(_ - _)(7, 2)` returns 5.

Annotations, type parameters, checks, objects, mutation and modules remain
outside this subset.

## Compare execution paths

[Run the comparison corpus](corpus/README.md) with `bash corpus/replay.sh`.
The [observed results](corpus/observed.md) show which differences arise
before execution and which appear only in a particular evaluator.

## Replay the checks

```sh
node tests/regression.cjs
node tests/regression.cjs --provisional
```

The suite passed 227 default checks and 11 provisional observations.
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
