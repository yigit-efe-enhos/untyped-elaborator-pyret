# Observed outcomes at `80bb451`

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
| [relative-direct](README.md#structural-comparisons) | global | runtime:div-by-zero | value:false | runtime:div-by-zero | value:false | Potential bug |
| [relative-stored](README.md#structural-comparisons) | global | runtime:div-by-zero | value:false | value:false | value:false | Potential bug |
| [mixed-direct](README.md#structural-comparisons) | global | value:false | value:false | value:false | value:true | Potential bug |
| [mixed-stored](README.md#structural-comparisons) | global | value:false | value:true | value:true | value:true | Potential bug |
| [length](README.md#unicode-and-square-roots) | global | value:2 | value:2 | value:1 | value:1 | Bug in Lean Core |
| [collision](README.md#unicode-and-square-roots) | global | value:false | value:false | value:true | value:true | Bug in Lean Core |
| [sqrt](README.md#unicode-and-square-roots) | global | runtime:overflow | runtime:domain-error | value:~0 | value:~0 | Bug in Lean Core |
| [caught-payload](README.md#caught-errors) | global | resolve:missing-builtin-prims | value:26 | value:13 | value:13 | Potential bug |

## Reading the results

`resolve:missing-builtin-prims` means Ordinary JS rejected the internal
module import before running the program. Only the other three paths
produced payload lengths.

The [assessments](README.md#cases) describe how we interpret the differences.
The replay checks the four recorded outcomes only.

- `value:` gives the returned value. `runtime:` records what happened during
  execution. `runtime:stuck` means Core could make no further step.
- `resolve:`, `type:`, `compile:` and `translation:` record rejections before
  execution. The two typed columns share a compiler, so a repeated type or
  well-formedness error represents one rejection. Neither backend ran.
- `unavailable:` indicates a tool failure and `unknown:` an unclassified
  result. Neither counts as a match. If setup fails before the runner starts,
  no cases run.
