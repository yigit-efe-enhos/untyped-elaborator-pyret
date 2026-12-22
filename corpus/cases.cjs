// Expected observations for this pin
// Column order is ordinary JS, Static JS, typed Lean, untyped elaborator
// The only print wrapper goes on the last expression

const type = "type:type-error";
const early = "runtime:uninitialized";
const empty = "use static empty-context\n";
const letrec = "letrec x = x: x end";

function example(id, expression, expected, declarations = "", header = "") {
  return { id, expression, expected, declarations, header };
}

module.exports = [
  example("if-types", 'if true: 42 else: "no" end', ["value:42", type, type, "value:42"]),
  example("dead-arity", "if true: 42 else: not(true, false) end",
    ["value:42", type, type, "translation:arity"]),
  example("plus", '"a" + "b"', ['value:"ab"', type, type, "runtime:stuck"]),

  example("capture", "f()", ["value:2", "value:1", "value:1", "value:1"],
    "rec a = lam(): 1 end\nrec f = lam(): a() end\nrec shadow a = lam(): 2 end\n"),
  example("self", "block:\n  x = if false: x else: (lam(x): x end)(3) end\n  x\nend",
    ["resolve:unbound", "value:3", "value:3", "value:3"], "", empty),
  example("letrec", letrec, [early, "runtime:user-raise", "runtime:user-raise", "runtime:user-raise"]),
  example("letrec-empty", letrec,
    [early, "compile:well-formed", "compile:well-formed", "translation:value-letrec"], "", empty),

  example("length", 'string-length("\\uDBF6\\uDC00")',
    ["value:2", "value:2", "value:1", "value:1"]),
  example("collision", '"\\uDBF6\\uDC00" == "\\uD800"',
    ["value:false", "value:false", "value:true", "value:true"]),
  example("sqrt", "num-sqrt(2 / num-expt(10, 620))",
    ["runtime:overflow", "runtime:domain-error", "value:~0", "value:~0"]),
];
