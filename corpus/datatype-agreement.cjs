const fs = require("node:fs");
const path = require("node:path");
const { outcome, referenceOutcome } = require("./run.cjs");
const cases = require("./datatype-cases.cjs");
const dir = process.argv[2];
if (!dir || process.argv.length !== 3) {
  console.error("Usage: node corpus/datatype-agreement.cjs <replay directory>");
  process.exit(2);
}

let checked = 0, excluded = 0, incomplete = 0, same = 0;
const coreDiff = [], backendDiff = [], bothDiff = [];
const observed = x => /^(value|runtime):.+$/.test(x);

for (const c of cases) {
  try {
    const row = JSON.parse(fs.readFileSync(path.join(dir, c.id + ".json"), "utf8"));
    if (["id", "header", "declarations", "expression"].some(k => c[k] !== row.test[k]))
      throw Error("different input");
    const { raw, results: [, js, lean, ref] } = row;
    if (!Array.isArray(row.results) || row.results.length !== 4) throw Error("expected four lanes");
    if ((raw.staticFailure && (raw.check || raw.js || raw.lean)) ||
        (raw.check?.ok === false && raw.lean))
      throw Error("contradictory compilation or checker evidence");
    if ((!raw.check && raw.staticFailure && js === lean && /^(type|compile):/.test(lean)) ||
        (raw.check?.ok === false && lean === "check:rejected")) {
      excluded++;
      console.log(c.id, "excluded", lean);
      continue;
    }
    if (raw.check?.ok !== true) throw Error("no successful Core check");
    checked++;
    if (raw.lean?.kind !== "done" || !observed(lean) || outcome(raw.lean.outcome) !== lean)
      throw Error("typed Lean " + lean);
    const haveJS = observed(js) && raw.js?.outcome && !raw.js.stdout && outcome(raw.js.outcome) === js;
    const haveRef = /^(value|runtime|translation):.+$/.test(ref) && raw.reference &&
      referenceOutcome(raw.reference) === ref;
    if (haveJS && js !== lean) backendDiff.push(c.id);
    if (haveRef && lean !== ref) {
      coreDiff.push(c.id);
      if (haveJS && js === lean) bothDiff.push(c.id);
    }
    if (!haveJS || !haveRef) throw Error("Static JS " + js + ", untyped " + ref);
    if (js === lean && lean === ref) same++;
    else console.log(c.id, "Static JS", js, "typed Lean", lean, "untyped", ref);
  } catch (e) {
    incomplete++;
    console.error(c.id, "incomplete", e.message);
  }
}

console.log({ checked, excluded, incomplete, threeWayMatches: same });
console.log("Typed Lean differs from untyped", coreDiff.length, ...coreDiff);
console.log("Both typed paths agree and differ from untyped", bothDiff.length, ...bothDiff);
console.log("Static JS differs from typed Lean", backendDiff.length, ...backendDiff);
process.exitCode = incomplete || !checked ? 2 : same !== checked ? 1 : 0;
