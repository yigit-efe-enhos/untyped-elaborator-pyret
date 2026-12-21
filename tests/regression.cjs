const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");

const header = "dependencies=0 leaf=interactions main=";
const lit = value => "StaticPyret.Expr.lit (StaticPyret.Lit." + value + ")";
const num = n => lit("num (StaticPyret.NumVal." + n + ")");
const exact = (n, d = 1) => num("exact " + n + " " + d);
const bool = b => lit("bool " + b);
const pair = id => "StaticPyret.Expr.tuple\n  (some " + id + ")\n  [" + exact(1) + ",\n   " + exact(2) + "]";
let values = 0, failures = 0, rejections = 0, malformedPackets = 0;

function run(input, flags = ["--no-prelude"]) {
  return spawnSync(process.execPath, ["../src/run.cjs", ...flags], {
    cwd: __dirname, input, encoding: "utf8",
  });
}

function check(label, r, expected, ok) {
  if (ok && !r.error) return;
  const actual = r.error ?? r.signal ?? "exit " + r.status;
  assert.fail(label + "\nExpected " + expected + "\nActual " + actual +
    "\nstdout " + JSON.stringify(r.stdout) + "\nstderr " + JSON.stringify(r.stderr));
}

function accepts(source, value, main, flags) {
  const r = run(source, flags);
  const start = header + (main ?? "StaticPyret.Expr.");
  const end = "value=" + value + " store=[]";
  check(JSON.stringify(source), r, "exit 0, " + start + " … " + end + ", empty stderr",
    r.status === 0 && r.stderr === "" && r.stdout.startsWith(start) && r.stdout.endsWith("\n" + end + "\n"));
  values++;
}

function rejects(source, message, flags) {
  const r = run(source, flags);
  const label = JSON.stringify(source) + (flags ? " " + flags.join(" ") : "");
  check(label, r, "exit 1, empty stdout and stderr matching " + message,
    r.status === 1 && r.stdout === "" && message.test(r.stderr));
  rejections++;
}

function fails(source, kind = "divByZero") {
  const r = run(source);
  const error = kind === "stuck" ? kind : "runtime error: StaticPyret.DynErr." + kind;
  check(JSON.stringify(source), r, "exit 1, a Core main and " + error,
    r.status === 1 && r.stdout.startsWith(header + "StaticPyret.Expr.") && r.stderr.trim() === error);
  failures++;
}

function rejectsPacket(packet, message) {
  const input = JSON.stringify(packet);
  const r = spawnSync("lake", ["env", "lean", "--run", "../../../../src/Reference.lean"], {
    cwd: __dirname + "/../.build/reference/lang/formal", input, encoding: "utf8",
  });
  check("Malformed packet " + input, r, "exit 1, empty stdout and stderr matching " + message,
    r.status === 1 && r.stdout === "" && message.test(r.stderr));
  malformedPackets++;
}

function regression() {
  // Parser and closed program context
  rejects("1 +", /^parse: .*interactions/);
  rejects("1", /^context:/, ["--prelude"]);
  rejects("import foo as bar\n1", /^context: .*unsupported s-import/);
  rejects("use context static-pyret\n1", /^context: .*unsupported s-use/);
  rejects("provide *\n1", /^context: .*unsupported s-provide-all/);

  // Both Static header spellings select the same closed context, even with the flag.
  accepts("use static empty-context\n1 + 2", exact(3), undefined, []);
  accepts("use static context empty-context\nnothing", lit("nothing"), undefined, []);
  rejects("use static empty-context\nnot(true)", /^translation: interactions:2:0-.*unsupported call not in empty-context/);
  rejects("use static context empty-context\n(num-abs)(-2)", /^translation: .*unsupported call num-abs in empty-context/, []);
  rejects("1", /^context: .*expected use static/, []);
  rejects("use static\n1", /^parse: .*interactions/, []);
  for (const mod of ["prelude", "global", 'context file("ctx.arr")'])
    rejects("use static " + mod + "\n1", /^context: interactions:1:0-.*unsupported s-use/, []);
  rejects("use static empty-context\nimport foo as bar\n1", /^context: .*unsupported s-import/, []);

  // Empty programs return nothing. Empty nested blocks fail at either gate.
  accepts("", lit("nothing"), lit("nothing"));
  accepts("  \n", lit("nothing"), lit("nothing"));
  accepts("# a comment\n", lit("nothing"), lit("nothing"));
  rejects("block: end", /^well-formed: .*wf-empty-block/);
  rejects("{block: end;2}.{0}", /^well-formed: .*wf-empty-block/);

  // Projection checks the receiver, including blocks and skipped branches.
  rejects("block: 1\n2 end", /^well-formed: .*wf-err/);
  rejects("{block: 1\n2 end;3}.{0}", /^well-formed: interactions:1:8-1:9 wf-err/);
  rejects("{if true: 1 else: {1;2}.{1001} end;3}.{0}", /^well-formed: .*tuple-get-bad-index/);
  accepts("{1 + (2 * 3);2}.{0}", exact(7));

  // Well-formedness and grouping
  rejects("1 + 2 * 3", /^well-formed: interactions:1:0-1:9 mixed-binops/);
  rejects("{1 + 2 * 3;2}.{0}", /^well-formed: .*mixed-binops/);
  accepts("1 + (2 * 3)", exact(7));
  rejects("1/0", /^well-formed: .*zero-fraction/);
  rejects("if true: 1 end", /^well-formed: .*single-branch-if/);
  rejects("block: 1 / 0\n3 end", /^well-formed: .*wf-err/);
  rejects("{1;2}.{-1}", /^well-formed: .*tuple-get-bad-index/);

  // Unsupported syntax is rejected even in a skipped branch.
  rejects("if true: 1 else: lam(x): x end end", /^translation: interactions:1:17-1:30 unsupported s-lam/);
  rejects("{a;b} = {1;2}\na", /^translation: interactions:1:0-.*unsupported s-let/);
  rejects("1 ^ f", /^translation: .*unsupported pipeline/);
  rejects("f(1)", /^translation: .*unsupported call f/);

  // Literal serialization and precision past the JS safe integer limit
  for (const [source, n] of [
    ["1", 1], ["# a comment\n42", 42], ["9007199254740993", "9007199254740993"], ["-42", "(-42)"],
  ])
    accepts(source, exact(n), exact(n));
  accepts("1.5", exact(3, 2));
  accepts("9007199254740993.125", exact("72057594037927945", 8));
  accepts("1/2", exact(1, 2));
  accepts("9007199254740993/2", exact("9007199254740993", 2));
  accepts("~1", num("rough 4607182418800017408"));
  accepts("~1/2", num("rough 4602678819172646912"));
  accepts('"π"', lit('str "π"'));
  accepts("nothing", lit("nothing"));

  // Keep literal Pyret escapes intact until the parser sees them.
  accepts('"\\uD800" == "\\uFFFD"', bool(false));
  accepts('"\\uDC00" == "\\uFFFD"', bool(false));
  accepts('"\\uD800" == "\\uDC00"', bool(false));
  accepts('"\\uFFFD"', lit('str "\uFFFD"'));
  accepts('"\\uD83D\\uDE00"', lit('str "😀"'));
  accepts('"😀"', lit('str "😀"'));
  accepts('"A\\uD800B"', lit('str "A\u{10D800}B"'));

  // Parentheses preserve a direct name. A user block remains a computed target.
  accepts("not(true)", bool(false));
  accepts("(not)(true)", bool(false));
  accepts("((not))(true)", bool(false));
  accepts("(num-abs)(-2)", exact(2));
  rejects("(block: not end)(true)", /^translation: .*unsupported call target/);

  // Numeric arithmetic and comparisons
  accepts("1 + 2", exact(3));
  accepts("9007199254740993 + 1", exact("9007199254740994"));
  accepts("1 + ~2.0", num("rough 4613937818241073152"));
  accepts("10 - 3 - 2", exact(5));
  accepts("1 / 3", exact(1, 3));
  accepts("(2 <= 2) and (3 > 1) and (4 >= 4) and (1 <> 2)", bool(true));

  // Numeric operators do not concatenate. Check direct call arity before evaluation.
  fails('"a" + "b"', "stuck");
  rejects("not(true, false)", /^translation: .*wrong arity for not/);
  rejects("if true: 1 else: not(true, false) end", /^translation: .*wrong arity for not/);

  // Infix =~ is equal-now. Only the explicit approximate call tolerates close values.
  accepts("1/2 =~ 2/4", bool(true));
  accepts("1 =~ 1.0000001", bool(false));
  accepts("roughly-equal(1, 1.0000001)", bool(true));
  accepts('not("a" =~ "b")', bool(true));
  fails("~1 =~ ~1", "equalityFailure");
  fails('(~1.0 =~ 1.0000001) and not("a" =~ "b")', "equalityFailure");
  accepts("roughly-equal(~1, ~1)", bool(true));
  fails("equal-now(~1, ~1)", "equalityFailure");

  // Conditional selection
  accepts("if (1 + 2) < 4: if false: 1 / 0 else: 6 * 7 end else: 0 end", exact(42));
  accepts("if false: 1 / 0 else: 3 end", exact(3));
  fails("if true: 1 / 0 else: 3 end");
  fails("1 / 0");
  accepts("if false: 1 else if true: 2 end", exact(2));
  accepts("ask: | true then: 1 | ((1 / 0) > 0) then: 2 | otherwise: 3 end", exact(1));
  accepts("ask: | false then: 1 | otherwise: 9 end", exact(9));
  accepts("when false: 1 / 0 end", lit("nothing"));
  accepts("when true: 2 end", lit("nothing"));
  fails("when true: 1 / 0 end");

  // Check the right operand only when selected, preserving its Boolean value.
  fails("true and 1", "userRaise");
  accepts("false and 1", bool(false));
  fails("false or 1", "userRaise");
  accepts("true or 1", bool(true));
  accepts("true and false", bool(false));
  accepts("true and true", bool(true));
  accepts("false or false", bool(false));
  accepts("false or true", bool(true));

  // The same failing operand is skipped or selected.
  accepts("false and ((1 / 0) == 1)", bool(false));
  fails("true and ((1 / 0) == 1)");
  accepts("true or ((1 / 0) == 1)", bool(true));
  fails("false or ((1 / 0) == 1)");

  // Sequencing and allocation counts expose skipped or repeated evaluation.
  accepts("if true and {true;false}.{0}: {1;2} else: {3;4} end", pair(2));
  accepts("if false or {true;false}.{0}: {1;2} else: {3;4} end", pair(2));
  accepts("1\n2", exact(2));
  accepts("block: {1;2}\n3 end", exact(3));
  fails("block: {1 / 0;2}\n3 end");
  accepts("if true: {1;2} else: {1;2} end", pair(1));
  accepts("if {true;false}.{0}: {1;2} else: {3;4} end", pair(2));
  accepts("block: {3;4}\n{1;2} end", pair(2));

  // Tuple fields evaluate left to right before projection.
  accepts("{1;2}", pair(1));
  accepts("{1;2}.{1}", exact(2));
  fails("{1;1 / 0}.{0}");
  accepts("{{1;2};{1;2}}.{0}", pair(1));
  accepts("{{1;2};{1;2}}.{1}", pair(2));

  // Exercise malformed private transport separately from source syntax.
  rejectsPacket({}, /^bridge:/);
  for (const unit of [-1, 65536]) {
    const str = { tag: "s-str", loc: "test", units: [unit] };
    const block = { tag: "s-block", loc: "test", stmts: [str] };
    const program = { tag: "s-program", loc: "test", context: null, block };
    rejectsPacket({ uri: "interactions", source: "", noPrelude: true, program },
      unit < 0 ? /^bridge: Natural number expected/ : /^bridge: test invalid UTF-16 unit/);
  }
}

function provisional() {
  // These observations guard the current implementation while decisions are open.

  // Builtin selection and aliases
  rejects("num-add(1, 2)", /^translation: .*unsupported call/);
  accepts('string-append("a", "b")', lit('str "ab"'));
  accepts("not(is-nothing(num-abs(-3)))", bool(true));
  accepts('string-toupper("a")', lit('str "A"'));

  // No match currently raises. Out-of-bounds projection gets stuck.
  fails("ask: | false then: 1 end", "userRaise");
  fails("if false: 1 else if false: 2 end", "userRaise");
  fails("{1;2}.{2}", "stuck");

  // Tuple equality and identity
  accepts("{1;2} == {1;2}", bool(true));
  accepts("{1;2} <=> {1;2}", bool(false));

  // Reversing the fields changes which error occurs first.
  fails("{1 / 0; ~1 == ~1}");
  fails("{~1 == ~1; 1 / 0}", "equalityFailure");
}

const flags = process.argv.slice(2);
if (flags.length === 0) regression();
else if (flags.length === 1 && flags[0] === "--provisional") provisional();
else throw new Error("Usage: node tests/regression.cjs [--provisional]");

const total = values + failures + rejections + malformedPackets;
console.log(flags.length ? "Provisional observations passed" : "Reference regressions passed",
  { total, values, failures, rejections, malformedPackets });
