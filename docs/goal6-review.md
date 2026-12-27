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

Expect `f40365fb8424c2fa74d502689b2375a280637776`, Lean 4.36.0 and a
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
Then read [decodeNode](../src/Reference.lean#L129). It splits the receiver
from the arguments. A section such as `_.m(_)` takes the receiver first.

[translate](../src/Reference.lean#L568) places self outside the argument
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
[The bridge](../src/run.cjs#L21) erases simple signatures and type
applications. No value is rebuilt. Typed Core uses `instFields` for
specialization, retaining the record identity and binding methods later.
See `formal/StaticPyret/Eval.lean` lines 167–187. Try the
[polymorphic method tests](../tests/regression.cjs#L342) next.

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
here it returns the original inner cell. [translateMembers](../src/Reference.lean#L659)
allocates mutable fields. [updateRecord](../src/Reference.lean#L549)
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

The longer runs take several minutes. Expect 11 provisional checks,
345 default checks and 22 cases with zero unexpected outcomes. The
[recorded differences](../corpus/README.md) include the earlier tolerance,
Unicode, square-root and caught-message examples. The [agreement report](../corpus/README.md#check-agreement-separately)
exits 1 for three Lean disagreements. Matching this table
does not establish universal agreement. These examples use closed
contexts. Modules, row and key polymorphism and general annotation
semantics remain outside this review.
