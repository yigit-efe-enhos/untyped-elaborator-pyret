# Observed outcomes at `ef916990`

Run with `bash corpus/replay.sh` on the [pinned build](README.md#replay).

[Context](README.md#what-each-column-runs) applies to the last three columns.

Ordinary JS always uses the default imports. The two Lean columns share Core.

| Case | Context | Ordinary JS | Static Pyret | Typed Lean | Untyped elaborated | Assessment |
|---|---|---|---|---|---|---|
| [if-types](README.md#branches) | global | value:42 | type:type-error | Not run | value:42 | Expected behaviour (Static type check) |
| [dead-arity](README.md#branches) | global | value:42 | type:type-error | Not run | translation:arity | Expected behaviour (Static type check) |
| [plus](README.md#operators) | global | value:"ab" | type:type-error | Not run | runtime:stuck | Expected behaviour (Static type check) |
| [capture](README.md#scope) | global | value:2 | value:1 | value:1 | value:1 | Expected behaviour |
| [let-var](README.md#scope) | global | resolve:immutable | value:3 | value:3 | value:3 | Expected behaviour in Static Pyret, open in ordinary Pyret |
| [relative-direct](README.md#structural-comparisons) | global | runtime:div-by-zero | value:false | value:false | value:false | Expected behaviour in Static Pyret, open in ordinary Pyret |
| [relative-stored](README.md#structural-comparisons) | global | runtime:div-by-zero | value:false | value:false | value:false | Expected behaviour in Static Pyret, open in ordinary Pyret |
| [caught-payload](README.md#caught-errors) | global | resolve:missing-builtin-prims | value:13 | value:13 | value:13 | Ordinary harness limitation |
| [object-plus](README.md#objects) | global | value:3 | type:type-error | Not run | runtime:stuck | Expected behaviour (Static type check) |
| [bang-data](README.md#objects) | global | compile:mutable-field-nyi | value:7 | value:7 | value:7 | Ordinary compiler limitation |
| [bang-nested](README.md#objects) | global | compile:mutable-field-nyi | value:true | value:true | value:true | Ordinary compiler limitation |
| [bang-plain](README.md#objects) | global | compile:mutable-field-nyi | value:false | value:false | value:false | Ordinary compiler limitation |
| [bang-wide](README.md#objects) | global | compile:mutable-field-nyi | type:type-error | Not run | value:false | Expected behaviour (Static type check) |
| [bang-caught](README.md#objects) | global | resolve:missing-builtin-prims | type:type-error | Not run | value:false | Expected behaviour (Static type check) |
| [rec-shadow-function](README.md#recursive-shadowing) | global | value:2 | value:1 | value:1 | value:2 | Open Static Pyret binding bug |
| [rec-shadow-singleton](README.md#recursive-shadowing) | global | value:false | value:true | value:true | value:false | Open Static Pyret binding bug |
| [rec-shadow-self-read](README.md#recursive-shadowing) | global | runtime:uninitialized | value:true | value:true | runtime:uninitialized | Open Static Pyret binding bug |
| [rec-shadow-nested](README.md#recursive-shadowing) | global | value:2 | runtime:domain-error | check:rejected | value:2 | Open Static Pyret binding bug (Core rejection, outside checked comparison) |
| [rec-shadow-mutual](README.md#recursive-shadowing) | global | value:22 | value:8 | value:8 | value:22 | Open Static Pyret binding bug |

## Reading the results

Of the [19 examples](README.md#cases), eight agree across the three Static paths,
four show the same [recursive shadowing bug](README.md#recursive-shadowing),
six are Static type errors and one fails Core checking. `check:rejected` means
the checker rejected the generated program before Lean evaluation.
**Not run** means the shared compiler rejected the
source before either typed backend could execute. The raw JSON preserves
the single diagnostic in both typed slots.

- `resolve:missing-builtin-prims` means the ordinary harness could not load the internal module.
  `compile:mutable-field-nyi` means phase0 lacks mutable-field desugaring.
  Neither tells us what ordinary Pyret would return.
- `resolve:`, `compile:`, `type:` and `translation:` record failures before execution.
  `value:` and `runtime:` record results during execution. `runtime:stuck` means Core
  could make no further step.
- `unavailable:` indicates a tool failure and `unknown:` an unclassified result.
  Both fail the check.

The [eight four-way regressions](../tests/four-way.cjs) run alongside these
cases by default. See [replay and agreement](README.md#replay) for the two checks.
