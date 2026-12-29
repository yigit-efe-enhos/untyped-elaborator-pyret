const corpus = require("./cases.cjs");
const regressions = require("../tests/four-way.cjs");
const shadowProbes = require("../tests/shadow-probes.cjs");
const all = [...corpus, ...regressions];
const fourWay = new Set(regressions.map(test => test.id));

const ids = [...all, ...shadowProbes].map(test => test.id);
if (new Set(ids).size !== ids.length)
  throw Error("Duplicate case ID across corpus and regressions");

function selectCases(args) {
  if (args.length === 0) return all;
  if (args.length === 1 && args[0] === "--corpus") return corpus;
  if (args.length === 1 && args[0] === "--regressions") return regressions;
  if (args.length === 1 && args[0] === "--shadow-probes") return shadowProbes;
  throw Error("Expected [--corpus | --shadow-probes | --regressions]");
}

module.exports = { selectCases, fourWay };
