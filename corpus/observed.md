# Observed outcomes at `ef916990`

Run with `bash corpus/replay.sh` on the [pinned build](README.md#replay).

[Context](README.md#what-each-column-runs) applies to the last three columns.

Ordinary JS always uses the default imports. The two Lean columns share Core.

| Case | Context | Ordinary JS | Static Pyret | Typed Lean | Untyped elaborated | Assessment |
|---|---|---|---|---|---|---|
| [if-types](README.md#branches) | global | value:42 | type:type-error | type:type-error | value:42 | Expected behaviour |
| [dead-arity](README.md#branches) | global | value:42 | type:type-error | type:type-error | translation:arity | Expected behaviour |
| [plus](README.md#operators) | global | value:"ab" | type:type-error | type:type-error | runtime:stuck | Expected behaviour |
| [capture](README.md#scope) | global | value:2 | value:1 | value:1 | value:1 | Expected behaviour |
| [let-var](README.md#scope) | global | resolve:immutable | value:3 | value:3 | value:3 | Potential bug |
| [relative-direct](README.md#structural-comparisons) | global | runtime:div-by-zero | value:false | value:false | value:false | Fixed; ordinary Pyret differs |
| [relative-stored](README.md#structural-comparisons) | global | runtime:div-by-zero | value:false | value:false | value:false | Potential bug |
| [mixed-direct](README.md#structural-comparisons) | global | value:false | value:false | value:false | value:false | Fixed |
| [mixed-stored](README.md#structural-comparisons) | global | value:false | value:false | value:false | value:false | Fixed |
| [mixed-inferred](README.md#structural-comparisons) | global | value:false | value:false | value:false | value:false | Fixed |
| [mixed-annotated](README.md#structural-comparisons) | global | value:false | value:false | value:false | value:false | Fixed |
| [length](README.md#unicode-and-square-roots) | global | value:2 | value:2 | value:2 | value:2 | Fixed in Lean Core |
| [collision](README.md#unicode-and-square-roots) | global | value:false | value:false | value:false | value:false | Fixed in Lean Core |
| [sqrt](README.md#unicode-and-square-roots) | global | value:~1.4142135623731e-310 | value:rough-bits:28624001168207 | value:rough-bits:28624001168207 | value:rough-bits:28624001168207 | Fixed in both backends |
| [caught-payload](README.md#caught-errors) | global | resolve:missing-builtin-prims | value:13 | value:13 | value:13 | Fixed; ordinary harness limitation |
| [object-plus](README.md#objects) | global | value:3 | type:type-error | type:type-error | runtime:stuck | Expected behaviour |
| [new-row](README.md#objects) | global | value:101 | value:101 | value:101 | value:101 | Fixed |
| [bang-data](README.md#objects) | global | compile:mutable-field-nyi | value:7 | value:7 | value:7 | Potential bug |
| [bang-nested](README.md#objects) | global | compile:mutable-field-nyi | value:true | value:true | value:true | Potential bug |
| [bang-plain](README.md#objects) | global | compile:mutable-field-nyi | value:false | value:false | value:false | Potential bug |
| [bang-wide](README.md#objects) | global | compile:mutable-field-nyi | type:type-error | type:type-error | value:false | Expected behaviour |
| [bang-caught](README.md#objects) | global | resolve:missing-builtin-prims | type:type-error | type:type-error | value:false | Expected behaviour |

## Reading the results

`resolve:missing-builtin-prims` means Ordinary JS rejected the internal
module import before running the program. In bang-caught the typed compiler also rejects the source.
`compile:mutable-field-nyi` records phase0’s missing mutable-field desugaring.

The [assessments](README.md#cases) describe how we interpret the differences.
The replay checks the four recorded outcomes only. The [agreement report](README.md#check-agreement-separately) reports all 16 Core-checked inputs in three-way agreement, with 6 typed rejections and no incomplete outcomes.

- `value:` gives the returned value. `runtime:` records what happened during
  execution. `value:rough-bits:` records exact binary64 bits in the Static lanes.
  Ordinary JS prints its usual numeral. `runtime:stuck` means Core could make no further step.
- `resolve:`, `type:`, `compile:` and `translation:` record rejections before
  execution. The two typed columns share a compiler, so a repeated type or
  well-formedness error represents one rejection. Neither backend ran.
- `unavailable:` indicates a tool failure and `unknown:` an unclassified
  result. Neither counts as a match. If setup fails before the runner starts,
  no cases run.
