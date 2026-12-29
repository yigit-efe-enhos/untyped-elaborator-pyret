// Expected observations for this pin
// Column order is Ordinary JS, Static Pyret, Typed Lean, Untyped elaborated
// The only print wrapper goes on the last expression

const type = "type:type-error";
const compare = "({1; 0}, {10; 1})";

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

  example("caught-payload", `prim-try-catch(lam() block:
  _ = 1 / 0
  0
end, lam(t,p): string-length(to-repr(p)) end)`,
    ["resolve:missing-builtin-prims", "value:13", "value:13", "value:13"], "include builtin-prims\n"),

  example("object-plus", "p + 2", ["value:3", type, type, "runtime:stuck"],
    "p = {x: 1, method _plus(self, y): self.x + y end}\n"),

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

  example("rec-shadow-function", "a()",
    ["value:2", "value:1", "value:1", "value:2"],
    "fun a(): 1 end\nrec shadow a = lam(): 2 end\n"),
  example("rec-shadow-singleton", "is-A(a)",
    ["value:false", "value:true", "value:true", "value:false"],
    "data A: | a end\nrec shadow a = 2\n"),
  example("rec-shadow-self-read", "is-A(a)",
    ["runtime:uninitialized", "value:true", "value:true", "runtime:uninitialized"],
    "data A: | a end\nrec shadow a = a\n"),
  example("rec-shadow-nested", "outer()",
    ["value:2", "runtime:domain-error", "check:rejected", "value:2"],
    "fun outer() block:\nfun a(): 1 end\nrec shadow a = lam(): 2 end\na()\nend\n"),
  example("rec-shadow-mutual", "left(3)",
    ["value:22", "value:8", "value:8", "value:22"],
    "fun left(n): if n == 0: 7 else: right(n - 1) end end\nfun right(n): if n == 0: 8 else: left(n - 1) end end\nrec shadow left = lam(n): 22 end\n"),
];
