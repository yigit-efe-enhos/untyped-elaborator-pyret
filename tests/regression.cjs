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

function bindings() {
  accepts("x = 3\ny = x + 1\nx * y", exact(12));
  accepts("let x = 3, y = x + 1: x * y end", exact(12));
  accepts("x = 1\nblock: shadow x = x + 1\nx end", exact(2));
  accepts("x = 1\nblock: shadow x = x + 1\nx end\nx", exact(1));
  accepts("shadow x = 7\nx", exact(7));
  accepts("use static empty-context\nnot = 2\nnot", exact(2));
  accepts("shadow nothing = 5\nnothing", exact(5));
  accepts("x = {1;2}\nx <=> x", bool(true));
  accepts("x = 1", lit("nothing"));
  fails("_ = 1 / 0\n42");
  fails("x = ~1 == ~1\ny = 1 / 0\nx", "equalityFailure");
  rejects("x = x + 1\nx", /translation: .*unsupported name x/);
  rejects("x = y\ny = 1\nx", /translation: .*unsupported name y/);
  rejects("block: x = 1\nx end\nx", /translation: .*unsupported name x/);
  rejects("x = 1\nblock: x = 2\nx end", /translation: .*shadowing x/);
  rejects("not = 1\nnot", /translation: .*shadowing not/);
  rejects("x = 1\nx = 2\nx", /well-formed: .*duplicate-id/);
}

function calls() {
  accepts("f = (lam(x): lam(y): x - y end end)(9)\nf(2)", exact(7));
  accepts("x = 7\nf = lam(): x end\nblock: shadow x = 1\nf() end", exact(7));
  accepts("x = 7\n(lam(shadow x): x end)(2)", exact(2));
  accepts("(lam(x, y): x - y end)(9, 2)", exact(7));
  accepts("shadow not = lam(x, y): x - y end\nnot(9, 2)", exact(7));
  accepts("use static empty-context\nnot = lam(x): x end\nnot(true)", bool(true));
  accepts("negate = not\nnegate(true)", bool(false));
  accepts("f = lam(): 1 / 0 end\n42", exact(42));
  accepts("(lam(x): x <=> x end)({1;2})", bool(true));
  accepts("within-abs(1)(2, 3)", bool(true));
  accepts("make = num-within-abs\nmake(1)(2, 4)", bool(false));
  fails("f = within(-1)\n42", "domainError");
  rejects("x = 1\nlam(x): x end", /translation: .*shadowing x/);
  rejects("not = lam(x): x end\nnot(1)", /translation: .*shadowing not/);
  rejects("f = lam(): f() end\nf()", /translation: .*unsupported call f/);
  // Core evaluates the target, then each argument, then checks shape and arity.
  fails("(1 / 0)(~1 == ~1)");
  fails("(lam(x, y): 0 end)(~1 == ~1, 1 / 0)", "equalityFailure");
  fails("(lam(): 0 end)(1 / 0)");
  fails("(lam(x): x end)()", "stuck");
  fails("(1)(2)", "stuck");
}

function recursion() {
  accepts("use static empty-context\nfun fact(n): if n == 0: 1 else: n * fact(n - 1) end end\nfact(5)", exact(120));
  accepts("offset = 3\nfun f(n): if n == 0: offset else: g(n - 1, 2) end end\n" +
    "fun g(n, k): f(n) + k end\nf(2)", exact(7));
  accepts("rec f = lam(n): if n == 0: 1 else: f(n - 1) end end\nf(3)", exact(1));
  accepts("letrec f = (lam(n): g(n) end), g = lam(n): n + 1 end: f(3) end", exact(4));
  accepts("f = block: fun add(x): lam(y): x + y end end\nadd end\nf(1)(2)", exact(3));
  rejects("fun f(): g() end\nx = 1\nfun g(): x end\nf()", /translation: .*unsupported call g/);
  initialized("rec x = 2\nx", exact(2), 1);
  fails("fun f(x): x end\nf()", "stuck");
}

// Observe both the result and the number of initialized private cells.
// Keep accepts strict about the empty store for all cell-free examples.
function initialized(source, value, count) {
  const r = run(source);
  const [main, result] = r.stdout.split("\nvalue=");
  const store = result?.slice(value.length);
  check(JSON.stringify(source), r, value + " with " + count + " initialized cells",
    r.status === 0 && !r.stderr && main.startsWith(header) && result?.startsWith(value + " store=[") &&
    store.match(/StaticPyret.StoreCell.refCell/g)?.length === count && !store.includes("(StaticPyret.Ty.top) none"));
  values++;
}

function recursiveScope() {
  accepts("use static empty-context\nnothing = 5\nnothing", exact(5));
  accepts("use static context empty-context\n(lam(nothing): nothing end)(7)", exact(7));
  rejects("nothing = 5\nnothing", /translation: .*shadowing nothing/);

  const a = "rec a = lam(): 1 end\n";
  const b = "rec shadow a = lam(): 2 end\n";
  const f = "rec f = lam(): a() end\n";
  accepts(a + b + "a()", exact(2));
  accepts("rec shadow a = lam(): 1 end\n" + b + "a()", exact(2));
  accepts(f + a + b + "f()", exact(1));
  accepts(a + f + b + "f()", exact(1));
  accepts(a + b + f + "f()", exact(2));
  accepts(a + "rec shadow a = lam(): a() + 1 end\na()", exact(2));
  accepts("a = 4\nrec shadow a = lam(n): if n == 0: 1 else: a(n - 1) end end\na(3)", exact(1));
  rejects("letrec a = lam(): 1 end, shadow a = lam(): 2 end: a() end", /duplicate letrec binding/);
  rejects("letrec x = 1, shadow x = 2: x end", /duplicate letrec binding/);
}

function implicitSelfScope() {
  // A read in the skipped branch reserves a slot, not a prior declaration.
  const local = expr => "block:\n  x = if false: x else: " + expr + " end\n  x\nend";
  for (const header of ["", "use static empty-context\n"]) {
    for (const expr of ["(lam(x): x end)(3)", "let x = 3: x end",
      "block: x = 3\n    x\n  end", "(lam({x; y}): x end)({3;4})"]) {
      initialized(header + local(expr), exact(3), 1);
    }
    fails(header + "block:\n  x = block: rec x = 3\n    x\n  end + x\n  x\nend", "uninitialized");
  }
  initialized(local("block: rec x = 3\n    x\n  end"), exact(3), 2);
  initialized(local("block: y = if false: y else: (lam(x): x end)(5) end\n    y\n  end"), exact(5), 2);
  accepts("block: f = lam(n): if n == 0: (lam(f): f end)(6) else: f(n - 1) end end\nf(2) end", exact(6));

  // A real binder, including the completed local, still requires shadow.
  rejects(local("(lam(x): (lam(x): x end)(4) end)(3)"), /translation: .*shadowing x/);
  rejects("block: x = if false: x else: 3 end\n(lam(x): x end)(4) end", /translation: .*shadowing x/);
  rejects("block: rec f = lam(n): if n == 0: (lam(f): f end)(6) else: f(n - 1) end end\nf(2) end",
    /translation: .*shadowing f/);
  initialized("block: x = if false: x else: 3 end\n(lam(shadow x): x end)(4) end", exact(4), 1);
}

function initialization() {
  initialized("use static empty-context\nrec x = 2\nx", exact(2), 1);
  rejects("use static empty-context\nletrec x = 2: x end", /value letrec unsupported/);
  initialized("rec a = 1\nrec shadow a = a + 1\nrec shadow a = a + 2\na", exact(4), 3);
  initialized("rec t = {1;2}\nrec g = lam(): t end\ng() <=> t", bool(true), 2);
  initialized("fun get(): x end\nrec x = 7\nget()", exact(7), 2);
  initialized("rec a = 1\nrec f = lam(): a end\nrec shadow a = 2\nf()", exact(1), 3);
  initialized("letrec f = lam(): y end, y = 3: f() end", exact(3), 2);
  initialized("letrec x = 2, y = x + 1: y end", exact(3), 2);
  fails("rec x = x\nx", "uninitialized");
  fails("rec x = y\nrec y = 2\nx", "uninitialized");
  fails("x = 1\nrec shadow x = x + 1\nx", "uninitialized");
  fails("rec x = f()\nfun f(): 3 end\nx", "uninitialized");
  fails("letrec x = y, y = 2: x end", "userRaise");
  fails("letrec x = x: x end", "userRaise");
  fails("letrec x = 1 / 0, y = y: x end");
  fails("rec x = ~1 == ~1\nrec y = 1 / 0\ny", "equalityFailure");

  // Only local statement bindings have the pinned self-reference rule.
  fails("block: x = x + 1\nx end", "uninitialized");
  accepts("block: f = lam(n): if n == 0: 1 else: f(n - 1) end end\nf(3) end", exact(1));
  accepts("block: x = (lam(x): x end)(2)\nx end", exact(2));
  rejects("let x = x + 1: x end", /translation: .*unsupported name x/);
}

function patternsAndPipes() {
  accepts("{a; {b; c}; d} = {1; {2; 3}; 4}\na + b + c + d", exact(10));
  accepts("{a; b} as t = {{1;2}; 3}\na <=> t.{0}", bool(true));
  accepts("let {a; b} = {7; 2}: a - b end", exact(5));
  accepts("(lam({a;b}, x): a - b - x end)({7;2}, 1)", exact(4));
  accepts("fun f({a;b}, {c;d}): a - b - c - d end\nf({9;2}, {3;1})", exact(3));
  fails("{a; _} = {1; 1 / 0}\na");
  fails("{a; b} = {1; 2}.{0}\na", "stuck");
  accepts("true ^ not", bool(false));
  accepts("1 ^ (lam(x): x + 1 end) ^ (lam(x): x * 2 end)", exact(4));
  accepts("{1;2} ^ (lam(x): x <=> x end)", bool(true));
  // left ^ right is right(left), including target evaluation before arguments.
  fails("(1 / 0) ^ (block: if false: lam(x): x end else if false: lam(x): x end end end)", "userRaise");
}

function sections() {
  accepts("(_ - _)(7, 2)", exact(5));
  accepts("x = 9\nf = x - _\nf(2)", exact(7));
  accepts("p = num-max(_, 1 / 0)\n42", exact(42));
  accepts("apply = _(_)\napply(not, false)", bool(true));
  accepts("fst = _.{0}\nfst({7;2})", exact(7));
  accepts("(_ ^ _)(false, not)", bool(true));
  fails("p = num-max(_, 1 / 0)\np(3)");
}

function regression() {
  implicitSelfScope();
  recursiveScope();
  initialization();
  sections();
  patternsAndPipes();
  recursion();
  calls();
  bindings();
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

  accepts("if true: 1 else: lam(x): x end end", exact(1));
  rejects("if true: 1 else: lam(x): missing end end", /translation: .*unsupported name missing/);
  accepts("{a;b} = {1;2}\na", exact(1));
  rejects("1 ^ f", /^translation: .*unsupported call f/);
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
  accepts("(block: not end)(true)", bool(false));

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
console.log(flags.length ? "Provisional observations passed" : "Untyped elaborator regressions passed",
  { total, values, failures, rejections, malformedPackets });
