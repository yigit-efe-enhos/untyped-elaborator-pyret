const fs = require("node:fs");
const { typed, ordinary, untypedElaborator, observe, serialize } = require("./run.cjs");
const probes = require("./datatype-cases.cjs");

async function main() {
  const typedOnly = process.argv[2] === "--typed-only";
  if (process.argv.length !== (typedOnly ? 3 : 2)) throw Error("expected [--typed-only]");
  const dir = fs.mkdtempSync(typedOnly ? "comparison/datatype-typed-" : "comparison/datatype-probes-");
  const lanes = typedOnly ? ["Static Pyret", "Typed Lean"] :
    ["Ordinary JS", "Static Pyret", "Typed Lean", "Untyped elaborated"];
  console.log("Logs in", dir);
  const rows = ["| Case | " + lanes.join(" | ") + " |", "|---|" + "---|".repeat(lanes.length)];
  let checked = 0, excluded = 0, matched = 0;
  const backendDiff = [], coreDiff = [], incomplete = [], unexpected = [];
  const observed = x => /^(value|runtime):.+$/.test(x);
  if (new Set(probes.map(t => t.id)).size !== probes.length) throw Error("duplicate probe name");
  for (const test of probes) {
    const source = test.header + test.declarations + test.expression;
    const raw = {};
    const [js, lean] = await typed(source, raw);
    const ref = typedOnly ? undefined :
      await observe(raw, "reference", () => untypedElaborator(source, raw));
    const results = typedOnly ? [js, lean] :
      [await observe(raw, "ordinary", () => ordinary(test, raw, dir)), js, lean, ref];
    fs.writeFileSync(dir + "/" + test.id + ".json", serialize({ test, lanes, results, raw }));
    console.log(test.id, ...results);
    rows.push("| " + [test.id, ...results].join(" | ") + " |");

    const rejected = (raw.staticFailure && js === lean && /^(type|compile):/.test(lean)) ||
      (raw.check?.ok === false && lean === "check:rejected");
    if (rejected) excluded++;
    else if (raw.check?.ok !== true) incomplete.push(test.id);
    else {
      checked++;
      const haveJS = raw.js?.outcome && observed(js);
      const haveLean = raw.lean?.kind === "done" && observed(lean);
      const haveRef = raw.reference && (observed(ref) || /^translation:.+/.test(ref));
      if (haveJS && haveLean && js !== lean) backendDiff.push(test.id);
      if (!typedOnly && haveLean && haveRef && lean !== ref) coreDiff.push(test.id);
      if (!haveJS || !haveLean || (!typedOnly && !haveRef)) incomplete.push(test.id);
      else if (js === lean && (typedOnly || lean === ref)) matched++;
    }
    const expected = /^(type|compile|runtime|check):/.test(test.expected) ?
      test.expected : "value:" + test.expected;
    if (lean !== expected) unexpected.push([test.id, expected, lean]);
  }
  fs.writeFileSync(dir + "/observed.md", rows.join("\n") + "\n");
  console.log({ lanes, checked, excluded, matched, incomplete, backendDiff, coreDiff, unexpected });
  process.exitCode = incomplete.length || !checked ? 2 :
    matched !== checked || unexpected.length ? 1 : 0;
}
main().catch(e => { console.error(e); process.exitCode = 2; });
