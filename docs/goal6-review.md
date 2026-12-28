# Goal 6 • review with a prepared checkout

Keep the existing `pyret-lang`, `.build/reference` and `.lake` directories in
place. Open this repository's root folder in VS Code. The setup scripts
are for a fresh installation and need network access. For a prepared
checkout, start in the repository root and use the local tools directly.

```sh
git -C pyret-lang rev-parse HEAD
lean --version
lake env lean src/Reference.lean
```

Expect `ef9169900135bbbb2f6d1285f273db0c6a8ecd44`, Lean 4.36.0 and a
successful file check. The local upstream files below are relative to
`pyret-lang/lang`. The reference requires only the parser build and Lean.
The two typed paths are diagnostic.

## 1. When is self chosen?

```sh
node src/run.cjs --no-prelude <<'PYRET'
o = {x: 1, method readX(self): self.x end}
saved = o.readX
fun update(v): v.{x: 2} end
(saved() * 10) + update(o).readX()
PYRET
```

Read the last line. Exact 12 means the saved function saw 1 and projecting
the inherited method saw 2. Start with [Member and Surface](../src/Reference.lean#L32).
Then read [decodeNode](../src/Reference.lean#L136). It splits the receiver
from the arguments. A section such as `_.m(_)` takes the receiver first.

[translate](../src/Reference.lean#L574) places self outside the argument
lambda. For `method f(s,a,b)`, the body sees a at slot 0, b at 1 and s
at 2. Projection supplies s. Core extension keeps unmodified fields.
See `formal/StaticPyret/Semantics.lean` lines 656–708.

## 2. Does specializing a field create a new object?

```sh
node src/run.cjs --no-prelude <<'PYRET'
o = { id: lam<A>(x :: A) -> A: x end }
fun keep(v :: { id :: (Number -> Number) }): v end
identical(o, keep(o))
PYRET
```

Expect true. Remove the parameter annotation and expect true again.
[The bridge](../src/run.cjs#L26) erases simple signatures and type
applications. No value is rebuilt. Typed Core uses `instFields` for
specialization, retaining the record identity and binding methods later.
See `formal/StaticPyret/Eval.lean` lines 167–187. Try the
[polymorphic method tests](../tests/regression.cjs#L354) next.

## 3. Which cell changes?

```sh
node src/run.cjs --no-prelude <<'PYRET'
inner = {ref y: 7}
o = {ref x: inner.y}
ref-set(o!x, 11)
inner!y
PYRET
```

Expect 11. Dot projects a field. Bang reads the projected cell once, so
here it returns the original inner cell. [translateMembers](../src/Reference.lean#L663)
allocates mutable fields. [updateRecord](../src/Reference.lean#L554)
evaluates the receiver and all right sides before writing. Try swapping two
fields, then make the final right side raise. A failed update leaves earlier
effects of evaluating its operands intact.

Static Pyret now rejects bang on a field of type Any or a union containing
a non-reference. The untyped evaluator may read a cell or get stuck on
such a program. Compare [the bang rows](../corpus/observed.md) and
`src/ts-compiler/src/static/infer-expr.ts` lines 1556–1581.

## 4. Replay

```sh
node tests/regression.cjs --provisional
node tests/regression.cjs
npm_config_offline=true bash corpus/replay.sh
```

The longer runs take several minutes. The default suite passed 346 checks
(210 values, 50 expected runtime failures, 83 rejections, 3 malformed packets),
and the provisional suite passed 11. The prior 345 cases remain, with one
valid plain-object constructor test added and the buggy previous example
retained as a stuck control. Canonical upstream error tags were updated in
three assertions (two non-integer cases and one negative tolerance).
The default replay retains all 22 inputs and 88 recorded outcomes from
`27780a21`. It writes separate tables for [14 differences](../corpus/observed.md)
and [eight four-way regressions](../tests/four-way.cjs). Run the
[independent agreement check](../corpus/README.md#check-agreement-separately)
on the printed directory. At this pin it reports 16 checked, 6 excluded,
zero incomplete, 16 three-way matches and 8 four-way regression matches.
The original comparison with the earlier pin found 21 changed observations
before updating expectations.

Two additional checks use the same built reference and diagnostic compiler:

```sh
node tests/utf16-packet.cjs
(cd .build/reference/lang && typed=ready core=ready node ../../../corpus/goal6-probes.cjs)
```

The packet check confirms distinct lone-surrogate and Plane-16 field keys
at the private bridge boundary, plus a malformed code-unit control. It does
not assert new surface syntax. The focused probe suite covers the annotation
controls, mixed methods/functions, relative tolerance, cycles, constructors,
UTF-16 operations, caught errors and extreme square roots. The 28 checked
inputs all agree between Static JS, typed Lean and the independently
elaborated program. Two controls are rejected by the typed compiler; none
are incomplete. A separate independent review ran 28 checked probes with
three-way agreement and two typed exclusions; inputs may overlap, so the
counts are not additive.

## 5. What changed after the earlier Goal 6 report?

- [Tolerance repair](https://github.com/jpolitz/pyret-lang/commit/a772522bc2eba4a4408529d970a927e02b91897a): no local type-directed branch;
  the existing temporary general driver uses the repaired Core equality step.
- [Plain-object construction](https://github.com/jpolitz/pyret-lang/commit/05d5d9264a9f768db2b8b3351116f54e774ebf94): the reference no longer special-cases
  `new-row` keys. The existing maker protocol evaluates the constructor once.
  Real table receivers remain deferred to the table goal.
- [Canonical caught errors](https://github.com/jpolitz/pyret-lang/commit/5f8f8a26cecf3cee83c79d3e5bae64ea15e74944): the reference already passed the Core
  payload through. Canonical tags replace the old JavaScript-specific messages.
- [UTF-16 and scaled numeric operations](https://github.com/jpolitz/pyret-lang/commit/ef9169900135bbbb2f6d1285f273db0c6a8ecd44): the reference uses native
  `PString` for literals and field keys, converting the parser's UTF-16 arrays
  directly, and retains exact rough-number bits in the four-way regression report.

Native Lean and generated Static JS were tested; the separate WASM build was
not run because Emscripten is not available on this machine.
Core and the typed compiler were not modified. These finite observations are
not a theorem of contextual equivalence. General equality fast-path agreement,
modules, actual tables, row and key polymorphism, custom ADT equality hooks,
and general annotation semantics remain separate future work.
