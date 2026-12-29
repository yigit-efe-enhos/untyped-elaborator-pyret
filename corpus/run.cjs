// Run from the archived lang directory via replay.sh
// No typed result is supplied to the untyped elaborator or used to choose its expected result
const fs = require("node:fs");
const { spawnSync } = require("node:child_process");
const { selectCases, fourWay } = require("./suites.cjs");
const lanes = ["Ordinary JS", "Static Pyret",
  "Typed Lean", "Untyped elaborated"];
const fuel = 10000;
const outputDir = process.env.PYRET_CORPUS_OUTPUT_DIR ?? "comparison";
const serialize = data => JSON.stringify(data, (_, v) => typeof v === "bigint" ? String(v) : v, 2);

function node(args, input, env = process.env) {
  const res = spawnSync(process.execPath, args, {
    input, env, encoding: "utf8", timeout: 90000, maxBuffer: 8 * 1024 * 1024,
  });
  if (res.error || res.signal) throw res.error ?? Error(res.signal);
  return { status: res.status, stdout: res.stdout, stderr: res.stderr };
}

function ordinary(test, raw, dir) {
  if (process.env.ordinary !== "ready") return "unavailable:ordinary-build";
  const source = dir + "/" + test.id + ".arr";
  const output = dir + "/program.jarr";
  fs.writeFileSync(source, test.declarations + "print(torepr(" + test.expression + "))\n");
  const c = raw.compile = node(["build/phase0/pyret.jarr", "--outfile", output,
    "--build-runnable", source, "--builtin-js-dir", "src/js/trove/",
    "--builtin-arr-dir", "src/arr/trove/", "--compiled-dir", dir + "/compiled/",
    "-no-check-mode", "-no-display-progress", "--require-config", "src/scripts/standalone-configA.json"]);
  if (c.status !== 0) {
    if (test.declarations.startsWith("include builtin-prims\n") &&
        c.stderr.includes("Could not find module builtin-prims in any of src/arr/trove/, src/js/trove/")) {
      return "resolve:missing-builtin-prims";
    }
    if (c.stderr.includes("NYI(desugar-member): s-mutable-field(")) return "compile:mutable-field-nyi";
    if (/The identifier .* is unbound/.test(c.stderr)) return "resolve:unbound";
    if (/expects the name .* to refer to a variable definition/.test(c.stderr)) return "resolve:immutable";
    if (/You may only define .*data declaration.* at the top-level|A variant may not be matched more than once/.test(c.stderr))
      return "compile:well-formed";
    return "unavailable:compiler-failure";
  }
  const r = raw.run = node([output], undefined, {
    ...process.env, NODE_PATH: process.cwd() + "/node_modules",
  });
  if (r.status === 0) {
    const match = r.stdout.match(/^(.+)The program didn't define any tests\.\n?$/);
    return match ? "value:" + match[1] : "unknown:stdout";
  }
  if (/The left side was not a defined convenience constructor/.test(r.stderr))
    return "runtime:undefined-convenience-constructor";
  if (/division by zero/.test(r.stderr)) return "runtime:div-by-zero";
  if (/roughnum overflow/.test(r.stderr)) return "runtime:overflow";
  if (/being used before .*initialized/.test(r.stderr)) return "runtime:uninitialized";
  if (/did not have a field named|does not exist in the object/.test(r.stderr)) return "runtime:field-not-found";
  if (/Cases on ref field needs to use ref|Cannot use ref in cases/.test(r.stderr)) return "runtime:ref-pattern";
  if (/Cannot update ref field/.test(r.stderr)) return "runtime:update-ref";
  if (/Patterns should have exactly the same number of field bindings/.test(r.stderr)) return "runtime:pattern-arity";
  if (/Attempted to compare two incomparable values/.test(r.stderr)) return "runtime:equality-failure";
  if (/Expected to get .* arguments when calling the function/.test(r.stderr)) return "runtime:arity";
  return "unknown:ordinary-error";
}

function untypedElaborator(source, raw) {
  const r = raw.reference = node(["../../../src/run.cjs", "--no-prelude"], source);
  return referenceOutcome(r);
}

function referenceOutcome(r) {
  if (r.status === 0) {
    const value = r.stdout.split("\nvalue=")[1]?.split(" store=")[0] ?? "";
    const scalar = value.replace(/\s+/g, " ").match(/^StaticPyret\.Expr\.lit \(StaticPyret\.Lit\.(.+)\)$/)?.[1] ?? "";
    const n = scalar.match(/^num \(StaticPyret\.NumVal\.exact (?:\((-\d+)\)|(\d+)) (\d+)\)$/);
    const b = scalar.match(/^bool (true|false)$/);
    if (n) return exactOutcome(n[1] ?? n[2], n[3]);
    if (b) return "value:" + b[1];
    const rough = scalar.match(/^num \(StaticPyret\.NumVal\.rough (\d+)\)$/);
    if (rough) return roughOutcome(rough[1]);
    const pair = value.replace(/\s+/g, " ").match(
      /^StaticPyret\.Expr\.tuple \(some \d+\) \[StaticPyret\.Expr\.lit \(StaticPyret\.Lit\.num \(StaticPyret\.NumVal\.exact (\d+|\(-\d+\)) 1\)\), StaticPyret\.Expr\.lit \(StaticPyret\.Lit\.num \(StaticPyret\.NumVal\.exact (\d+|\(-\d+\)) 1\)\)\]$/);
    if (pair) return "value:{" + pair.slice(1).map(n => n.replace(/[()]/g, "")).join("; ") + "}";
    if (/^StaticPyret\.Expr\.adtCtor\s/.test(value)) return "uncompared:adt";
    return "unknown:untyped-elaborator-value";
  }
  if (/^translation: .*wrong arity/.test(r.stderr)) return "translation:arity";
  if (/^translation: .*unsupported name x$/.test(r.stderr.trim())) return "translation:unbound";
  const rejection = r.stderr.match(/^(translation|parse|well-formed|context): (.+)/);
  if (rejection) return "translation:" + rejection[1] + " " + rejection[2];
  if (r.stdout.startsWith("dependencies=")) {
    if (r.stderr.trim() === "stuck") return "runtime:stuck";
    const err = r.stderr.match(/^runtime error: StaticPyret\.DynErr\.(\w+)/);
    if (err) return "runtime:" + err[1].replace(/[A-Z]/g, c => "-" + c.toLowerCase());
  }
  return "unknown:untyped-elaborator-error";
}

function exactOutcome(num, den) {
  return "value:" + num + (String(den) === "1" ? "" : "/" + den);
}

// Decimal binary64 bits provide a lossless comparison, unlike rounded display strings.
function roughOutcome(bits) {
  return "value:rough-bits:" + bits;
}

function outcome(o) {
  if (o.status === "dyn-err") return "runtime:" + o.err;
  if (o.status !== "val") return "unknown:" + o.status;
  const { kind, val } = o.value;
  if (kind === "bool") return "value:" + val;
  if (kind === "num" && val.tag === "exact") return exactOutcome(val.num, val.den);
  if (kind === "num" && val.tag === "rough") return roughOutcome(val.bits);
  if (kind === "tuple" && o.value.elems.length === 2 &&
      o.value.elems.every(x => x.kind === "num" && x.val.tag === "exact" && String(x.val.den) === "1"))
    return "value:{" + o.value.elems.map(x => x.val.num).join("; ") + "}";
  return "unknown:typed-value";
}

async function observe(raw, key, run) {
  try { return await run(); }
  catch (e) {
    raw[key + "Failure"] = String(e);
    return "unavailable:" + key;
  }
}

async function typed(source, raw) {
  const both = label => [label, label];
  if (process.env.typed !== "ready") return both("unavailable:typed-build");
  let sp, compiled;
  try {
    sp = require(process.cwd() + "/comparison/ts-compiler/static/index.js");
    compiled = sp.compileStatic(source, {
      uri: "interactions", baseDir: process.cwd(), noPrelude: true, skipLeanCheck: true,
    });
  } catch (e) {
    raw.staticFailure = String(e);
    if (sp && e instanceof sp.StaticTypeError) return both("type:" + e.code);
    if (sp && e instanceof sp.StaticCompileError) return both("compile:" + e.code);
    return both("unavailable:static-compiler");
  }

  const js = await observe(raw, "js", async () => {
    const result = await sp.evalStaticProgramAsync(compiled.ir, undefined, compiled.js);
    raw.js = { outcome: result.outcome, error: result.errorMessage, stdout: result.stdout };
    if (result.stdout) return "unknown:unexpected-output";
    return outcome(result.outcome);
  });
  const lean = await observe(raw, "lean", () => {
    if (process.env.core !== "ready") return "unavailable:lean-build";
    raw.check = sp.checkProgramCli(compiled.ir);
    if (!raw.check.ok) return "check:rejected";
    raw.lean = sp.evalProgramCli(compiled.ir, fuel);
    return raw.lean.kind === "done" ? outcome(raw.lean.outcome) : "unknown:" + raw.lean.kind;
  });
  return [js, lean];
}

async function main() {
  const cases = selectCases(process.argv.slice(2));
  const probes = process.argv[2] === "--shadow-probes";
  const dir = fs.mkdtempSync(outputDir + "/run-");
  const tables = new Map();
  let changes = 0;
  for (const test of cases) {
    const source = test.header + test.declarations + test.expression;
    const raw = {};
    const results = [
      await observe(raw, "ordinary", () => ordinary(test, raw, dir)),
      ...await typed(source, raw),
      await observe(raw, "reference", () => untypedElaborator(source, raw)),
    ];
    fs.writeFileSync(dir + "/" + test.id + ".json", serialize({ test, lanes, results, raw }));
    const context = test.header ? "empty" : "global";
    const report = probes ? "shadow-probes" : fourWay.has(test.id) ? "regressions" : "observed";
    if (!tables.has(report)) tables.set(report, []);
    // Raw results retain the shared compiler diagnostic in both typed slots.
    const displayed = results.slice();
    if (raw.staticFailure) displayed[2] = "Not run";
    tables.get(report).push("| " + [test.id, context, ...displayed].join(" | ") + " |");
    console.log(test.id, ...results);
    results.forEach((actual, i) => {
      if (actual === test.expected[i]) return;
      changes++;
      console.error(test.id, lanes[i], "expected", test.expected[i], "observed", actual);
    });
  }
  for (const [report, rows] of tables) {
    const title = probes ? "# Recursive shadowing probes" : report === "observed" ? "# Disagreement corpus" : "# Four-way regressions";
    const lines = [title, "", "| Case | Context | " + lanes.join(" | ") + " |",
      "|---|---|---|---|---|---|", ...rows];
    fs.writeFileSync(dir + "/" + report + ".md", lines.join("\n") + "\n");
    console.log(report, rows.length, "cases");
  }
  console.log(cases.length, "cases,", changes, "unexpected outcomes. Logs in", dir);
  if (changes) process.exitCode = 1;
}

module.exports = { ordinary, typed, outcome, referenceOutcome, untypedElaborator, observe, serialize };
if (require.main === module) main().catch(e => { console.error(e); process.exitCode = 1; });
