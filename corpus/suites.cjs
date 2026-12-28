// Replay and the independent agreement check default to both sets.
const corpus = require("./cases.cjs");
const regressions = require("../tests/four-way.cjs");
const all = [...corpus, ...regressions];
const fourWay = new Set(regressions.map(test => test.id));

if (new Set(all.map(test => test.id)).size !== all.length)
  throw Error("Duplicate case ID across corpus and regressions");

function selectCases(args) {
  if (args.length === 0) return all;
  if (args.length === 1 && args[0] === "--corpus") return corpus;
  if (args.length === 1 && args[0] === "--regressions") return regressions;
  throw Error("Expected [--corpus | --regressions]");
}

module.exports = { selectCases, fourWay };
