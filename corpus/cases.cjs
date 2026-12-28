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
    ["runtime:div-by-zero", "value:false", "value:false", "value:false"]),
  example("relative-stored", "cmp" + compare,
    ["runtime:div-by-zero", "value:false", "value:false", "value:false"], "cmp = within-rel(2)\n"),
  example("mixed-direct", "within-abs(1)" + mixed,
    ["value:false", "value:false", "value:false", "value:false"]),
  example("mixed-stored", "cmp" + mixed,
    ["value:false", "value:false", "value:false", "value:false"], "cmp = within-abs(1)\n"),

  example("mixed-inferred", "within-abs(1)({lam(): 1 end; 0}, b)",
    ["value:false", "value:false", "value:false", "value:false"],
    "b = {9; 0}\n"),
  example("mixed-annotated", "within-abs(1)({lam(): 1 end; 0}, b)",
    ["value:false", "value:false", "value:false", "value:false"],
    "b :: {Any; Number} = {9; 0}\n"),

  example("length", 'string-length("\\uDBF6\\uDC00")',
    ["value:2", "value:2", "value:2", "value:2"]),
  example("collision", '"\\uDBF6\\uDC00" == "\\uD800"',
    ["value:false", "value:false", "value:false", "value:false"]),
  example("sqrt", "num-sqrt(2 / num-expt(10, 620))",
    ["value:~1.4142135623731e-310", "value:rough-bits:28624001168207", "value:rough-bits:28624001168207", "value:rough-bits:28624001168207"]),

  example("caught-payload", `prim-try-catch(lam() block:
  _ = 1 / 0
  0
end, lam(t,p): string-length(to-repr(p)) end)`,
    ["resolve:missing-builtin-prims", "value:13", "value:13", "value:13"], "include builtin-prims\n"),

  example("object-plus", "p + 2", ["value:3", type, type, "runtime:stuck"],
    "p = {x: 1, method _plus(self, y): self.x + y end}\n"),
  example("new-row", "[r.new-row: 1]", ["value:101", "value:101", "value:101", "value:101"],
    "r = {new-row: {make1: lam(x): 101 end}, method row(self, x): 42 end}\n"),

  example("bang-data", "o!x",
    ["compile:mutable-field-nyi", "value:7", "value:7", "value:7"],
    "inner = {ref y: 7}\no = {x: inner.y}\n"),
  example("bang-nested", "o!x <=> inner.y",
    ["compile:mutable-field-nyi", "value:true", "value:true", "value:true"],
    "inner = {ref y: 7}\no = {ref x: inner.y}\n"),
  example("bang-plain", "is-ref((if true: o else: keep(o) end)!x)",
    ["compile:mutable-field-nyi", "value:false", "value:false", "value:false"],
    "o = {ref x: 1}\nfun keep(v): v end\n"),
  example("bang-wide", "is-ref((if true: o else: keep(o) end)!x)",
    ["compile:mutable-field-nyi", type, type, "value:false"],
    "o = {ref x: 1}\nfun keep(v :: {x :: Any}): v end\n"),
  example("bang-caught", "prim-try-catch(lam(): raise(o.x) end, lam(t,p): is-ref({x: p}!x) end)",
    ["resolve:missing-builtin-prims", type, type, "value:false"],
    "include builtin-prims\no = {ref x: 1}\n"),
];
