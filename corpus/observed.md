# Observed outcomes at `1e07ac0`

Run with `bash corpus/replay.sh` on the [pinned build](README.md#replay).

[Context](README.md#what-each-column-runs) applies to the last three columns.

Ordinary JS always uses the default imports. The two Lean columns share Core.

| Case | Context | Ordinary JS | Static JS | Typed Lean | Untyped elaborator | Assessment |
|---|---|---|---|---|---|---|
| [if-types](README.md#branches) | global | value:42 | type:type-error | type:type-error | value:42 | Expected behaviour |
| [dead-arity](README.md#branches) | global | value:42 | type:type-error | type:type-error | translation:arity | Expected behaviour |
| [plus](README.md#operators) | global | value:"ab" | type:type-error | type:type-error | runtime:stuck | Expected behaviour |
| [capture](README.md#scope) | global | value:2 | value:1 | value:1 | value:1 | Potential bug |
| [self](README.md#scope) | empty | resolve:unbound | value:3 | value:3 | value:3 | Potential bug |
| [letrec](README.md#early-reads) | global | runtime:uninitialized | runtime:user-raise | runtime:user-raise | runtime:user-raise | Potential bug |
| [letrec-empty](README.md#early-reads) | empty | runtime:uninitialized | compile:well-formed | compile:well-formed | translation:value-letrec | Expected behaviour |
| [length](README.md#unicode-and-square-roots) | global | value:2 | value:2 | value:1 | value:1 | Potential bug |
| [collision](README.md#unicode-and-square-roots) | global | value:false | value:false | value:true | value:true | Potential bug |
| [sqrt](README.md#unicode-and-square-roots) | global | runtime:overflow | runtime:domain-error | value:~0 | value:~0 | Potential bug |

## Reading the results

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
