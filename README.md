# Untyped Pyret elaborator

This untyped elaborator written in Lean translates a subset of Static Pyret expressions into
Core and runs them with Static Pyret’s evaluator. It lets you inspect the generated
Core expression and its result without running type inference or `checkDAG`.

[Review objects and methods offline](docs/goal6-review.md) with an existing build.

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

Setup fetches [pyret-lang at ef916990](https://github.com/jpolitz/pyret-lang/tree/ef9169900135bbbb2f6d1285f273db0c6a8ecd44)
into `pyret-lang/`. The build exports its `lang` tree into `.build/reference/`,
installs locked npm dependencies and builds the parsers and Lean modules.
Allow network access for GitHub, npm and any Elan toolchain download.
Third-party packages may emit deprecation warnings. The build refuses to
overwrite an existing cache. Reuse a build only for the same revision.
When moving from an earlier pin, keep the old checkout and cache together
and run setup in a fresh directory.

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
  An explicit header takes precedence. The sole supported include is
  `include builtin-prims` for exception handling and field tests. Other contexts, imports and exports are unsupported.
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
- With `rec a = lam(): 1 end`, then `rec f = lam(): a() end`, then
  `rec shadow a = lam(): 2 end`, calling `f()` returns 1. This is the
  intended Static behavior. Ordinary JS returns 2.
- Ordinary bindings, including local statements and `var`, enter scope
  after their initializer. Even a skipped branch or a delayed closure cannot
  refer to the new binding. A shadowing initializer can read a prior binding.
- Explicit `letrec` accepts values and functions in both contexts and rejects
  duplicate names. Lambda-only recursive groups use Core `letrec`. Other
  recursive groups allocate private slots, then initialize them once in
  source order. An early read raises `uninitialized` for both `rec` and
  `letrec`. All three Static paths supply the tag `uninitialized` as the
  caught runtime-error payload; the editor can still present richer diagnostics.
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

## Mutation, arrays and exceptions

Run this example with `node src/run.cjs --no-prelude`. It returns 7.

```pyret
include builtin-prims
var x = 1
a = [raw-array: x]
b = a
prim-try-catch(lam() block:
  x := 7
  _ = raw-array-set(b, 0, x)
  raise("stop")
end, lam(tag, payload): raw-array-get(a, 0) end)
```

- A `var` statement or `let var` binding creates one cell. Reading it gets its
  current value. Closures share the cell. Assignment updates the nearest binding
  if writable and returns `nothing`. Private recursive slots remain read-only
  to source programs. Writing to an unbound variable in its own initializer
  fails during translation.
- Global mode provides `raw-array-of`, `raw-array-get`, `raw-array-set` and
  `raw-array-length`. The initializer of `raw-array-of(value, count)` runs once,
  even for zero elements. Copies share the same value. Updates return the original
  array. Constructor aliases support bracket syntax and the `make` and
  `make0` through `make5` fields of `raw-array`. In `_.make2(_, 8)`, the first
  argument supplies the constructor and the second supplies the first element.
- Global mode also provides `raise`, `ref-get` and `ref-set`. A variable read
  does not expose a reference. A mutable object field exposes its cell through dot projection.
- In either context, `include builtin-prims` enables direct calls to
  `prim-try-catch(thunk, handler)`. Both arguments evaluate once in order before
  the protected thunk call. A handler receives the error tag and payload and sees
  preceding writes. With no explicit payload, both backends now supply the
  canonical error tag. See [caught-payload](corpus/README.md#caught-errors).

## Objects and methods

```pyret
o = {x: 1, method readX(self): self.x end}
saved = o.readX
fun update(v): v.{x: 2} end
(saved() * 10) + update(o).readX()
```

The result is 12. Projecting a method binds its receiver. Extending a record
creates a fresh record and preserves unmodified methods for later binding.
A saved function keeps its original receiver. Ordinary function fields also
keep their lexical environment. Constructor syntax uses the same field
lookup. On a plain object, `[r.new-row: a]` uses the actual `new-row`
constructor field and its maker methods. Only Static's table lowering
special-cases a table receiver; tables remain outside Goal 6. Infix arithmetic
and ordering remain numeric.
A method named `_plus` is callable explicitly.

- `o = {ref x: 1}` allocates a cell. `o.x` returns that cell. An extension
  that keeps the field shares the cell. `o!{x: 2}` returns the original object.
  Updates evaluate the receiver and all right sides once, in order, before
  writing. If a right side raises, its own effects remain visible.
- `o!x` projects once and reads exactly one cell. Static Pyret requires a
  field of reference type. A field widened to `Any` fails type checking.
  The untyped path emits a dereference even on rejected programs. If the
  field contains a number, evaluation gets stuck. See the [bang cases](corpus/README.md#objects).
- Receiver sections include `_.x`, `_.m(_)`, `_!x`, `_.{x: 2}` and `_!{x: 2}`.
  With `include builtin-prims`, direct calls to `has-field(o, "x")` test membership.
- The bridge erases simple signatures, type parameters and explicit type
  applications on supported expressions. Specializing a polymorphic method
  or function field therefore preserves object identity and leaves a method
  available for binding on projection. Names, Any, tuples, type applications,
  arrows and record fields are accepted as simple signatures. The bridge
  can erase a record's row tail without interpreting it. This provides no
  general row or key semantics. Checks, custom equality hooks, row indexing
  and general module loading remain outside this subset.

## Structural comparisons

Structural `within` comparators use Core's `eqStep` to visit children in
order and stop at the first unequal pair. When Core requests cycle tracking,
the traversal uses `identical` on both operands to recognize a pair already
on the current path. A later mismatch can settle an earlier unknown comparison.
The internal variant declarations supply the field counts Core needs for
substitution. Numeric-only comparators, ordinary equality and identity
retain the native operations for this subset. Custom equality hooks remain
outside the supported language.

Static Pyret can specialize a comparison using inferred types. The revised
Core short-circuits mismatches consistently and uses Boolean rather than
numeric mismatch sentinels. Both the direct and stored forms of
`within-rel(2)({1;0}, {10;1})` now return false on all three Static paths,
as do both [mixed-function regressions](tests/four-way.cjs) that differ only
by an annotation. See the [relative tolerance cases](corpus/README.md#structural-comparisons).
Equivalence of the two lowerings remains unproved.

## Compare execution paths

[Run the comparison corpus](corpus/README.md) with `bash corpus/replay.sh`.
The [observed results](corpus/observed.md) cover 14 differences. The same
command runs [eight four-way regressions](tests/four-way.cjs) in a separate
report. Run the [independent agreement check](corpus/README.md#check-agreement-separately)
on the printed directory to compare the implementations.

## Replay the checks

```sh
node tests/regression.cjs
node tests/regression.cjs --provisional
```

The suite passed 346 default checks (all previous inputs retained) and 11 provisional observations.
The summaries count expected evaluator errors under `failures`. A passing suite
exits zero. The provisional group records current builtin names and aliases,
no-match errors, tuple bounds and equality behavior. These finite checks do
not prove agreement with the typed compiler or JavaScript backends.

Core represents strings and field names with UTF-16 code units. The bridge
passes the parser's code units directly into `PString`, preserving both
surrogate pairs and lone surrogates. The earlier Unicode collision and
subnormal square-root discrepancies are resolved on the updated pin.
The [square-root regression](tests/four-way.cjs) records the exact binary64 bits
in the three Static lanes.

[The surface inventory](docs/surface-coverage.csv) is a historical source audit of
[the earlier c8f1ea56 revision](https://github.com/jpolitz/pyret-lang/tree/c8f1ea5645944ced58d354e6f386204083bf15db/lang).
Its typed behavior and candidate translations describe that audit. Use the scope
above and the regression suite for current executable support.

See [third-party notices](THIRD_PARTY_NOTICES.md) for the upstream patch attribution.
