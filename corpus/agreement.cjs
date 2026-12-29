// Inspect observed outcomes independently of the expected results in the fixtures.
const fs = require("node:fs");
const path = require("node:path");
const { selectCases, fourWay } = require("./suites.cjs");
const { outcome, referenceOutcome } = require("./run.cjs");
const dir = process.argv[2];
if (!dir || dir.startsWith("--")) {
  console.error("Usage: node corpus/agreement.cjs <replay directory> [--corpus | --shadow-probes | --regressions]");
  process.exit(2);
}

let cases;
try { cases = selectCases(process.argv.slice(3)); }
catch (e) { console.error(e.message); process.exit(2); }

const exclusions = new Set(["if-types", "dead-arity", "plus", "object-plus", "bang-wide", "bang-caught"]);
let checked = 0, excluded = 0, incomplete = 0, same = 0, allFour = 0;
const coreDiff = [], backendDiff = [], bothDiff = [];
const observed = x => /^(value|runtime):.+$/.test(x);

// Only sqrt uses two representations. Replay still checks the exact printed text.
function ordinaryValue(id, result) {
  if (id !== "sqrt") return result;
  const decimal = /^value:~(\d+\.\d+e-\d+)$/.exec(result);
  if (!decimal) throw Error("unrecognized square-root display " + result);
  const bits = Buffer.alloc(8);
  bits.writeDoubleBE(Number(decimal[1]));
  return "value:rough-bits:" + bits.readBigUInt64BE();
}

for (const c of cases) {
  try {
    const row = JSON.parse(fs.readFileSync(path.join(dir, c.id + ".json"), "utf8"));
    if (["id", "header", "declarations", "expression"].some(k => c[k] !== row.test[k]))
      throw Error("different input");
    const { raw, results: [ordinary, js, lean, ref] } = row;
    if (!Array.isArray(row.results) || row.results.length !== 4 || (raw.check?.ok === false && raw.lean) ||
        (raw.staticFailure && (raw.check || raw.js || raw.lean)))
      throw Error("contradictory evidence");
    const haveOrdinary = raw.compile && (observed(ordinary) ? raw.run : /^(resolve|compile):.+$/.test(ordinary));
    const haveRef = raw.reference && /^(value|runtime|translation):.+$/.test(ref);
    if (raw.staticFailure) {
      if (!exclusions.has(c.id) || js !== "type:type-error" || lean !== js)
        throw Error("unexpected Static rejection " + js);
      if (!haveOrdinary || !haveRef) throw Error("Ordinary JS " + ordinary + ", untyped " + ref);
      excluded++;
      console.log(c.id, "excluded", js, "(typed Lean not run)");
      continue;
    }
    if (raw.js?.stdout || (raw.js?.outcome && outcome(raw.js.outcome) !== js) ||
        (raw.reference && referenceOutcome(raw.reference) !== ref) ||
        (raw.lean?.kind === "done" && (!raw.lean.outcome || outcome(raw.lean.outcome) !== lean)))
      throw Error("inconsistent evidence");
    if (raw.check?.ok === false && ["rec-shadow-inline-block", "rec-shadow-block", "rec-shadow-nested"].includes(c.id)) {
      if (raw.check.error !== "set-ref on non-ref type") throw Error("unexpected Core rejection diagnostic");
      if (lean !== "check:rejected" || !raw.js?.outcome || !observed(js) || !haveOrdinary || !haveRef)
        throw Error("missing Core rejection evidence");
      excluded++;
      console.log(c.id, "excluded", lean, "Static JS", js, "untyped", ref);
      continue;
    }
    if (raw.check?.ok !== true) throw Error("no successful Core check");
    checked++;
    if (raw.lean?.kind !== "done" || !observed(lean)) throw Error("typed Lean " + lean);
    const haveJS = observed(js) && raw.js?.outcome;
    if (haveJS && js !== lean) backendDiff.push(c.id);
    if (haveRef && lean !== ref) {
      coreDiff.push(c.id);
      if (haveJS && js === lean) bothDiff.push(c.id);
    }
    if (!haveJS || !haveRef || !haveOrdinary)
      throw Error("Ordinary JS " + ordinary + ", Static JS " + js + ", untyped " + ref);
    if (js === lean && lean === ref) same++;
    else console.log(c.id, "Static JS", js, "typed Lean", lean, "untyped", ref);
    if (fourWay.has(c.id)) {
      if (ordinaryValue(c.id, ordinary) !== js) {
        console.log(c.id, "Ordinary JS", ordinary, "Static JS", js);
      } else if (js === lean && lean === ref) allFour++;
    }
  } catch (e) {
    incomplete++;
    console.error(c.id, "incomplete", e.message);
  }
}

console.log({ checked, excluded, incomplete, threeWayMatches: same });
console.log("Typed Lean differs from untyped", coreDiff.length, ...coreDiff);
console.log("Both typed paths agree and differ from untyped", bothDiff.length, ...bothDiff);
console.log("Static JS differs from typed Lean", backendDiff.length, ...backendDiff);
const total = cases.filter(c => fourWay.has(c.id)).length;
if (total) console.log("Four-way regression matches", allFour, "of", total);
process.exitCode = incomplete || !checked ? 2 : same !== checked || allFour !== total ? 1 : 0;
