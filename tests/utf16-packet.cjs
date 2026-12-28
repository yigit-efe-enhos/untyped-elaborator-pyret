// Exercise the private bridge independently of what field spellings the parser permits.
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const loc = "packet test";
const node = (tag, fields) => ({ tag, loc, ...fields });
const literal = n => node("s-num", { num: String(n), den: "1" });
const lone = [0xD800];
const pair = [0xDBF6, 0xDC00];
const object = node("s-obj", { fields: [
  node("s-data-field", { nameUnits: lone, value: literal(7) }),
  node("s-data-field", { nameUnits: pair, value: literal(9) }),
] });

function run(fieldUnits) {
  const dot = node("s-dot", { obj: object, fieldUnits });
  const block = node("s-block", { stmts: [dot] });
  const program = node("s-program", { context: null, builtinPrims: false, block });
  return spawnSync("lake", ["env", "lean", "--run", "../../../../src/Reference.lean"], {
    cwd: __dirname + "/../.build/reference/lang/formal",
    input: JSON.stringify({ uri: "interactions", source: "", noPrelude: true, program }),
    encoding: "utf8",
  });
}

for (const [field, n] of [[lone, 7], [pair, 9]]) {
  const r = run(field);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stderr, "");
  assert.match(r.stdout, new RegExp("\\nvalue=StaticPyret.Expr.lit \\(StaticPyret.Lit.num \\(StaticPyret.NumVal.exact " + n + " 1\\)\\) store=\\[\\]\\n$"));
}
const bad = run([65536]);
assert.equal(bad.status, 1);
assert.equal(bad.stdout, "");
assert.match(bad.stderr, /^bridge: packet test invalid UTF-16 unit/);
console.log("UTF-16 bridge: 3 packet controls passed (not surface programs)");
