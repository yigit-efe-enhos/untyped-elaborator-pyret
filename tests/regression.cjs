const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");

const header = "dependencies=0 leaf=interactions main=";
const lit = value => "StaticPyret.Expr.lit (StaticPyret.Lit." + value + ")";
function str(s) {
  const units = Array.from({ length: s.length }, (_, i) => s.charCodeAt(i));
  const part = "StaticPyret.Lit.str { units := #[" + units.join(", ") + "] }";
  const oneLine = "StaticPyret.Expr.lit (" + part + ")";
  return oneLine.length <= 80 ? oneLine : "StaticPyret.Expr.lit\n  (" + part + ")";
}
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
  fails("f = within(-1)\n42", "negativeTolerance");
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

function initializerScope() {
  // Even an unchosen branch must resolve names in the initializer's outer scope.
  const missing = /translation: .*unsupported name x/;
  const local = expr => "block:\n  x = if false: x else: " + expr + " end\n  x\nend";
  for (const header of ["", "use static empty-context\n"]) {
    for (const expr of ["(lam(x): x end)(3)", "let x = 3: x end",
      "block: x = 3\n    x\n  end", "(lam({x; y}): x end)({3;4})"]) {
      rejects(header + local(expr), missing);
    }
    rejects(header + "block:\n  x = block: rec x = 3\n    x\n  end + x\n  x\nend", missing);
    rejects(header + "block: var x = if false: x else: 3 end\nx end", missing);
    rejects(header + "block: var x = lam(): x end\nx end", missing);
    rejects(header + "block: var x = block: x := 1\n2 end\nx end", /mutable binding/);
    accepts(header + "block: x = (lam(x): x end)(3)\nx end", exact(3));
    accepts(header + "block: x = let x = 3: x end\nx end", exact(3));
    initialized(header + "var x = 4\nblock: var shadow x = x + 1\nx end", exact(5), 2);
    initialized(header + "letrec x = 3, y = x + 1: y end", exact(4), 2);
    fails(header + "letrec x = y, y = 3: x end", "uninitialized");
  }
  rejects(local("block: rec x = 3\n    x\n  end"), missing);
  rejects(local("block: y = if false: y else: (lam(x): x end)(5) end\n    y\n  end"), missing);
  rejects("block: f = lam(n): if n == 0: (lam(f): f end)(6) else: f(n - 1) end end\nf(2) end", /unsupported call f/);

  // A real binder, including the completed local, still requires shadow.
  rejects(local("(lam(x): (lam(x): x end)(4) end)(3)"), missing);
  rejects("block: x = if false: x else: 3 end\n(lam(x): x end)(4) end", missing);
  rejects("block: x = 3\n(lam(x): x end)(4) end", /translation: .*shadowing x/);
  rejects("block: rec f = lam(n): if n == 0: (lam(f): f end)(6) else: f(n - 1) end end\nf(2) end",
    /translation: .*shadowing f/);
  rejects("block: x = if false: x else: 3 end\n(lam(shadow x): x end)(4) end", missing);
  accepts("block: x = 3\n(lam(shadow x): x end)(4) end", exact(4));
}

function initialization() {
  initialized("use static empty-context\nrec x = 2\nx", exact(2), 1);
  initialized("use static empty-context\nletrec x = 2: x end", exact(2), 1);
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
  fails("letrec x = y, y = 2: x end", "uninitialized");
  fails("letrec x = x: x end", "uninitialized");
  fails("letrec x = 1 / 0, y = y: x end");
  fails("rec x = ~1 == ~1\nrec y = 1 / 0\ny", "equalityFailure");

  rejects("block: x = x + 1\nx end", /unsupported name x/);
  rejects("block: f = lam(n): if n == 0: 1 else: f(n - 1) end end\nf(3) end", /unsupported call f/);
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

function effects() {
  // Observe sharing through the program, independently of allocation numbers.
  function returns(source, value) {
    const r = run(source);
    check(JSON.stringify(source), r, value, r.status === 0 && !r.stderr &&
      r.stdout.startsWith(header) && r.stdout.includes("\nvalue=" + value + " store=["));
    values++;
  }

  returns("use static empty-context\nvar x = 1\nx := 2", lit("nothing"));
  returns("var x = 1\ny = x\nf = lam(): x end\nx := 7\n(y * 100) + f()", exact(107));
  returns("let var x = 2: block:\n  x := x + 1\n  x\nend end", exact(3));
  returns("var x = 2\nblock: var shadow x = x + 1\nx := 4 end\nx", exact(2));
  rejects("block: var x = block: x := 7\nx end\nx end", /mutable binding/);
  rejects("block: var x = block: x := 7\n3 end\nx end", /mutable binding/);
  rejects("block:\n  var f = lam(n): if n == 0: 0 else: f(n - 1) end end\n" +
    "  old = f\n  f := lam(n): 19 end\n  old(3)\nend", /unsupported call f/);
  rejects("block: var x = x\nx end", /unsupported name x/);
  rejects("var x = x\nx", /unsupported name x/);
  rejects("let var x = x: x end", /unsupported name x/);
  rejects("var x = 1\nblock: shadow x = 2\nx := 3 end", /mutable binding/);
  rejects("rec x = 1\nx := 3", /mutable binding/);
  returns("var x = 2\nis-ref(x)", bool(false));

  // Structural comparators stop at the first mismatch. Unknown is provisional
  // until all remaining pairs have been visited.
  returns("cmp = within-rel(2)\ncmp({1;0}, {10;1})", bool(false));
  returns("fun cmp(a,b): within-rel(2)(a,b) end\ncmp({1;0}, {10;1})", bool(false));
  returns("cmp = within-rel-now(2)\ncmp([raw-array: 1,0], [raw-array: 10,1])", bool(false));
  fails("cmp = within-rel(2)\ncmp({0;1}, {1;10})");
  returns("f = lam(): 0 end\ncmp = within-abs(0)\ncmp({f;1}, {f;2})", bool(false));
  fails("f = lam(): 0 end\ncmp = within-abs(0)\ncmp({f;1}, {f;1})", "equalityFailure");
  const cyclic = "include builtin-prims\nv = prim-try-catch(lam(): raise(1) end, lam(t,p): p end)\n" +
    "a = [raw-array: v,v]\nb = [raw-array: v,v]\n_ = raw-array-set(a,0,a)\n_ = raw-array-set(b,0,b)\n";
  returns(cyclic + "within-abs-now(0)(a,b)", bool(true));
  returns(cyclic + "_ = raw-array-set(a,1,2)\nwithin-abs-now(0)(a,b)", bool(false));

  const array = "a = [raw-array: 1]\n";
  returns(array + "b = a\nset = raw-array-set(_, 0, _)\n_ = set(b, 9)\nraw-array-get(a, 0)", exact(9));
  returns(array + "raw-array-set(a, 0, 2) <=> a", bool(true));
  returns(array + "b = [raw-array: 1]\nnot(a == b) and (a =~ b) and not(a <=> b)", bool(true));
  returns(array + "b = raw-array-of(a, 2)\nget = raw-array-get\n" +
    "_ = raw-array-set(get(b, 0), 0, 7)\nget(get(b, 1), 0)", exact(7));
  returns("ctor = (lam(c): c end)(raw-array)\nraw-array-length([ctor: 1,2,3,4,5,6])", exact(6));
  returns("pair = raw-array.make2\nraw-array-get(pair(4, 8), 1)", exact(8));
  returns("f = _.make2\nraw-array-get(f(raw-array)(7,8),1)", exact(8));
  returns("f = _.make2(7,8)\nraw-array-get(f(raw-array),1)", exact(8));
  returns("f = _.make2(_,8)\nraw-array-get(f(raw-array,7),1)", exact(8));
  returns("f = (_.make2)(_,8)\nraw-array-get(f(raw-array,7),1)", exact(8));
  returns("var n = 0\nfun tick() block:\n  n := n + 1\n  n\nend\nf = _.make2(_,tick())\n_ = f(raw-array,7)\n_ = f(raw-array,8)\nn", exact(2));
  returns("raw-array <=> raw-array", bool(false));
  fails("raw-array-get([raw-array: 0], -1)", "indexOutOfBounds");
  fails("raw-array-get([raw-array: 0], ~0)", "nonInteger");
  fails("raw-array-of(0, 1/2)", "nonInteger");
  fails('raw-array-set([raw-array: 0], 9, raise("value"))', "userRaise");
  fails('raw-array-of(1 / 0, raise("count"))');
  rejects("use static empty-context\n[raw-array: 1]", /unsupported name raw-array/);
  rejects("raw-array-get(1)", /wrong arity/);

  const trace = "var n = 0\nfun mark(i) block:\n  n := (n * 10) + i\n  i\nend\n";
  returns(trace + "_ = raw-array-of(mark(1), 0)\nn", exact(1));
  returns(trace + "_ = raw-array-of(mark(1), mark(3))\nn", exact(13));
  returns(trace + "_ = raw-array-set([raw-array: mark(1)], mark(2) - 2, mark(3))\nn", exact(123));
  returns(trace + "fun make() block:\n  _ = mark(1)\n  lam(a,b): a end\nend\n" +
    "_ = make()(mark(2), mark(3))\nn", exact(123));
  returns(trace + "fun make() block:\n  _ = mark(1)\n  lam(a): a end\nend\n_ = mark(2) ^ make()\nn", exact(12));
  returns(trace + "put = raw-array-set([raw-array: mark(1)], 0, _)\n_ = put(2)\n_ = put(3)\nn", exact(11));

  const inc = "include builtin-prims\n";
  fails("die = raise\ndie({1;2})", "userRaise");
  rejects("prim-try-catch(1, 2)", /unsupported call/);
  rejects(inc + "prim-try-catch(_, lam(t,p): 7 end)", /requires a direct call/);
  rejects(inc + "f = prim-try-catch\nf", /unsupported name/);
  accepts(inc + "shadow prim-try-catch = lam(): 7 end\nprim-try-catch()", exact(7));
  accepts("use static empty-context\n" + inc + "prim-try-catch(lam(): 1 / 0 end, lam(t,p): 5 end)", exact(5));
  returns(inc + array + "prim-try-catch(lam(): raise(a) end, lam(t,p): identical(p, a) end)", bool(true));
  rejects(inc + "block: var x = prim-try-catch(lam(): x end, lam(t,p): 5 end)\nx end", /unsupported name x/);
  returns(inc + "prim-try-catch(lam(): letrec x = x: x end end, lam(t,p): p end)",
    str("uninitialized"));
  for (const header of ["", "use static empty-context\n"]) {
    returns(header + inc + "prim-try-catch(lam(): letrec x = x: x end end, lam(t,p): t end)",
      str("uninitialized"));
    returns(header + inc + "letrec x = prim-try-catch(lam(): y end, lam(t,p): 5 end), y = 2: x + y end", exact(7));
  }
  returns(inc + trace + "fun thunk() block:\n  _ = mark(1)\n  lam() block:\n    _ = mark(3)\n" +
    "    raise(0)\n  end\nend\nfun handler() block:\n  _ = mark(2)\n  lam(t,p): mark(4) end\nend\n" +
    "_ = prim-try-catch(thunk(), handler())\nn", exact(1234));
  fails(inc + 'prim-try-catch(lam(): 1 / 0 end, raise("construct"))', "userRaise");
  fails(inc + 'prim-try-catch(lam(): raise("body") end, lam(t,p): 1 / 0 end)');
}

function objects() {
  const obj = "o = {x: 1, method readX(self): self.x end}\n";
  accepts(obj + "o.{x: 2}.readX()", exact(2));
  accepts(obj + "fun update(v): v.{x: 2} end\nupdate(o).readX()", exact(2));
  accepts(obj + "fun keep(v): v end\nkeep(o).{x: 2}.readX()", exact(2));
  accepts(obj + "f = o.readX\no.{x: 2, saved: f}.saved()", exact(1));
  accepts(obj + "p = o.{method readX(self): self.x + 3 end}\np.readX()", exact(4));
  accepts(obj + "f = _.{x: 5}\nf(o).readX()", exact(5));
  accepts(obj + "o <=> o.{x: 1}", bool(false));
  accepts("use static empty-context\n{x: 8}.x", exact(8));
  fails("{x: 8}!x", "stuck");
  accepts("{x: 3, y: 4} == {y: 4, x: 3}", bool(true));
  accepts("f = (_.add)(_, 5)\nf({x: 2, method add(s,a,b): (s.x * a) + b end}, 3)", exact(11));
  accepts("a = 9\no = {x: 2, method f(s,b): lam(c): a - (s.x + b + c) end end}\no.f(3)(1)", exact(3));
  accepts("o = {method me(s): s end}\no.me() <=> o", bool(true));
  accepts("o = {x: 7, f: method(s): s.x end}\no.f()", exact(7));
  accepts("o = {method make2(s,a,b): a - b end}\n[o: 7, 3]", exact(4));
  accepts('include builtin-prims\nhas-field({x: 1}, "x")', bool(true));
  accepts('include builtin-prims\nhas-field({}, "x")', bool(false));

  accepts(obj + "fun keep(v :: {x :: Number, readX :: ( -> Number)}): v end\nkeep(o).{x: 2}.readX()", exact(2));
  // The previous unconditional new-row rewrite was a bug; a plain object needs an actual constructor field.
  fails("r = {x: 7, method row(self, a): a + self.x end}\n[r.new-row: 4]", "stuck");
  accepts("r = {new-row: {make1: lam(a): a + 7 end}, method row(self, a): 42 end}\n[r.new-row: 4]", exact(11));
  // A monomorphic view preserves object identity and unbound methods.
  const identity = "o = { id: lam<A>(x :: A) -> A: x end }\n";
  accepts(identity + "fun keep(v): v end\nidentical(o, keep(o))", bool(true));
  accepts(identity + "fun keep(v :: { id :: (Number -> Number) }): v end\nidentical(o, keep(o))", bool(true));
  const poly = "o = {x: 1, method tag<A>(s, y :: A) -> {Number; A}: {s.x; y} end}\n" +
    "fun keep(v :: {x :: Number, tag :: (String -> {Number; String})}): v end\n";
  accepts(poly + "identical(o, keep(o))", bool(true));
  accepts(poly + 'keep(o).{x: 2}.tag("hi").{0}', exact(2));
  accepts(poly + 'f = o.tag<String>\nf("hi").{0}', exact(1));
  const field = "o = {x: 1, id: lam<A>(a :: A) -> A: a end, method read(s): s.x end}\n" +
    "p :: {x :: Number, id :: (Number -> Number), read :: ( -> Number)} = o\n";
  accepts(field + "o <=> p", bool(true));
  accepts(field + "p.{x: 2}.read()", exact(2));
  accepts(field + "p.id(9)", exact(9));

  const cell = "o = {ref x: 1}\n";
  initialized(cell + "p = {ref y: o.x}\np!y <=> o.x", bool(true), 2);
  initialized(cell + "fun probe(p :: Ref<Number>): is-ref({a: p}!a) end\nprobe(o.x)", bool(false), 1);
  initialized(cell + "p = o.{z: 2}\np!{x: 7}\no!x", exact(7), 1);
  initialized(cell + "ref-set(o.x, 3)\nref-get(o.x)", exact(3), 1);
  initialized(cell + "o!{x: 5} <=> o", bool(true), 1);
  initialized(cell + "read = _!x\nwrite = _!{x: 4}\nread(write(o))", exact(4), 1);
  initialized(cell + "p = {a: o.x}\np!a", exact(1), 1);
  initialized("o = {ref x: 1, ref y: 2}\no!{x: o!y, y: o!x}\n(o!x * 10) + o!y", exact(21), 2);
  initialized("include builtin-prims\no = {ref x: 1, ref y: 2}\n" +
    "prim-try-catch(lam(): o!{x: 9, y: 1 / 0}!x end, lam(t,p): o!x end)", exact(1), 2);
  fails("{x: 1 / 0, y: raise(2)}.y");
  fails("{x: raise(2)}.{y: 1 / 0}.y", "userRaise");
}

function regression() {
  objects();
  effects();
  initializerScope();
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
  accepts('"π"', str("π"));
  accepts("nothing", lit("nothing"));

  // Keep literal Pyret escapes intact until the parser sees them.
  accepts('"\\uD800" == "\\uFFFD"', bool(false));
  accepts('"\\uDC00" == "\\uFFFD"', bool(false));
  accepts('"\\uD800" == "\\uDC00"', bool(false));
  accepts('"\\uFFFD"', str("\uFFFD"));
  accepts('"\\uD83D\\uDE00"', str("😀"));
  accepts('"😀"', str("😀"));
  accepts('"A\\uD800B"', str("A\uD800B"));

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
  accepts('string-append("a", "b")', str("ab"));
  accepts("not(is-nothing(num-abs(-3)))", bool(true));
  accepts('string-toupper("a")', str("A"));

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
