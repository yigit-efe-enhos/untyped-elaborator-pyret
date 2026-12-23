// Expected observations for this pin
// Column order is Ordinary JS, Static Pyret, Typed Lean, Untyped elaborated
// The only print wrapper goes on the last expression

const type = "type:type-error";
const compare = "({1; 0}, {10; 1})";
const mixed = "({lam(): 1 end; 0}, {9; 0})";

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
  example("let-var", "let var x = 2:\n  block:\n    x := x + 1\n    x\n  end\nend",
    ["resolve:immutable", "value:3", "value:3", "value:3"]),

  example("relative-direct", "within-rel(2)" + compare,
    ["runtime:div-by-zero", "value:false", "runtime:div-by-zero", "value:false"]),
  example("relative-stored", "cmp" + compare,
    ["runtime:div-by-zero", "value:false", "value:false", "value:false"], "cmp = within-rel(2)\n"),
  example("mixed-direct", "within-abs(1)" + mixed,
    ["value:false", "value:false", "value:false", "value:true"]),
  example("mixed-stored", "cmp" + mixed,
    ["value:false", "value:true", "value:true", "value:true"], "cmp = within-abs(1)\n"),

  example("length", 'string-length("\\uDBF6\\uDC00")',
    ["value:2", "value:2", "value:1", "value:1"]),
  example("collision", '"\\uDBF6\\uDC00" == "\\uD800"',
    ["value:false", "value:false", "value:true", "value:true"]),
  example("sqrt", "num-sqrt(2 / num-expt(10, 620))",
    ["runtime:overflow", "runtime:domain-error", "value:~0", "value:~0"]),

  example("caught-payload", `prim-try-catch(lam() block:
  _ = 1 / 0
  0
end, lam(t,p): string-length(to-repr(p)) end)`,
    ["resolve:missing-builtin-prims", "value:26", "value:13", "value:13"], "include builtin-prims\n"),
];
