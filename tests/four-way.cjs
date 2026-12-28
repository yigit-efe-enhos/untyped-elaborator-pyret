// Historical cases from 27780a21 that agree at ef916990. Run bash corpus/replay.sh --regressions.
// Preserve all four original expectations, including ordinary Pyret’s printed rough number.
const mixed = "({lam(): 1 end; 0}, {9; 0})";

function example(id, expression, expected, declarations = "", header = "") {
  return { id, expression, expected, declarations, header };
}

module.exports = [
  // At f40365fb the general comparison used 0 and 1 for a mixed function/value
  // pair. Storage or an annotation could change false to true. Fixed in a772522b.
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

  // UTF-16 code units and a lone surrogate used to collide. The square root
  // previously overflowed or rounded to zero. Both repairs are in ef916990.
  example("length", 'string-length("\\uDBF6\\uDC00")',
    ["value:2", "value:2", "value:2", "value:2"]),
  example("collision", '"\\uDBF6\\uDC00" == "\\uD800"',
    ["value:false", "value:false", "value:false", "value:false"]),
  example("sqrt", "num-sqrt(2 / num-expt(10, 620))",
    ["value:~1.4142135623731e-310", "value:rough-bits:28624001168207", "value:rough-bits:28624001168207", "value:rough-bits:28624001168207"]),

  // Plain objects dispatch to new-row.make1. The table rewrite to row was fixed in 05d5d926.
  example("new-row", "[r.new-row: 1]", ["value:101", "value:101", "value:101", "value:101"],
    "r = {new-row: {make1: lam(x): 101 end}, method row(self, x): 42 end}\n"),
];
