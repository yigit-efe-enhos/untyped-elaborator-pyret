const probes = [];
function add(id, declarations, expression, expected) {
  probes.push({ id, header: "", declarations: declarations + "\n", expression, expected });
}

const choice = `data Choice:
  | zero-c
  | one-c(x :: Number)
  | two-c(x :: Number, y :: Number)
end`;
const choose = `cases (Choice) c:
  | two-c(a, b) => (10 * a) + b
  | one-c(a) => a
  | zero-c => 0
end`;
add("cases-reversed", choice + "\nc = two-c(3, 8)", choose, 38);
add("cases-reversed-one", choice + "\nc = one-c(5)", choose, 5);
add("cases-reversed-zero", choice + "\nc = zero-c", choose, 0);
add("cases-else", choice, "cases (Choice) one-c(1): | two-c(_, _) => 1 / 0 | else => 12 end", 12);
add("cases-once", choice + `
var hits = 0
fun next-c() block:
  hits := hits + 1
  two-c(4, 5)
end`, `cases (Choice) next-c():
  | two-c(_, b) => (hits * 10) + b
  | else => 1 / 0
end`, 15);
add("cases-closure", choice + `
fun choose(c :: Choice):
  cases (Choice) c:
    | two-c(a, b) => lam(): (10 * b) + a end
    | else => lam(): 0 end
  end
end`, "choose(two-c(2, 7))()", 72);
add("cases-tuple", "data Bundle: | bundle(pair :: {Number; Number}, scale :: Number) end",
  "cases (Bundle) bundle({3; 4}, 5): | bundle({a; b}, k) => (a * k) + b end", 19);
add("cases-shadow", choice + "\nx = 8",
  "cases (Choice) two-c(3, 7): | two-c(shadow x, _) => x | else => x end", 3);
add("constructor-alias", choice + "\nmake-c = two-c", "make-c(6, 4).y", 4);
add("constructor-order", choice + `
var count = 0
fun mark() block:
  count := count + 1
  count
end
c = two-c(mark(), mark())`, choose, 12);
add("singleton", choice, "(zero-c <=> zero-c) and not(zero-c <=> one-c(0))", true);
add("ctor-identity", choice + "\na = one-c(1)\nb = a",
  "(a <=> b) and not(a <=> one-c(1)) and (a == one-c(1))", true);
add("zero-arity", "data Marker: | marked() end",
  "cases (Marker) marked(): | marked() => marked() <=> marked() end", false);
add("predicate-nominal", choice + "\ndata Other: | other(x :: Number) end",
  "is-Choice(one-c(1)) and not(is-Choice(other(1))) and not(is-one-c({x: 1}))", true);
add("predicate-stored", choice + "\ncheck-c = is-two-c", "check-c(one-c(1))", false);
add("predicate-object", choice, "is-object(one-c(1)) and is-object(zero-c)", true);
add("predicate-erased", "data Wrap<A>: | wrap-it(v :: A) end",
  'is-Wrap<Number>(wrap-it("str")) and is-wrap-it<Boolean>(wrap-it(1))', true);
add("predicate-lexical", `p = block:
  data Local: | local-value end
  is-Local
end
q = block:
  data Local: | local-value end
  local-value
end`, "p(q)", "compile:well-formed");
add("recursive", `data Rose<A>:
  | bud(label :: A)
  | fork(left :: Rose<A>, right :: Rose<A>)
end
fun total(t :: Rose<Number>) -> Number:
  cases (Rose) t:
    | fork(l, r) => total(l) + total(r)
    | bud(x) => x
  end
end`, "total(fork(bud(7), fork(bud(4), bud(2))))", 13);
add("mutual", `data Path: | stop-here | step(tail :: Trail) end
data Trail: | trail(next :: Path) end`,
  `cases (Path) step(trail(stop-here)):
  | step(t) => cases (Trail) t: | trail(p) => is-stop-here(p) end
  | else => false
end`, true);

const slot = "data SlotBox: | slot-box(ref value :: Number) end\nb = slot-box(1)";
add("ref-snapshot", slot, `cases (SlotBox) b:
  | slot-box(ref saved) => block:
      b!{value: 9}
      {saved; b!value}
    end
end`, "{1; 9}");
add("ref-closure", slot + `
f = cases (SlotBox) b: | slot-box(ref saved) => lam(): saved end end
_ = b!{value: 9}`, "f()", 1);
add("ref-direct", slot, "is-ref(b.value)", true);
add("ref-alias", slot + "\na = b\n_ = a!{value: 7}", "b!value", 7);
add("ref-fresh", slot + "\na = slot-box(1)", "a.value <=> b.value", false);
add("ref-now", slot + "\na = slot-box(1)", "(a =~ b) and not(a == b)", true);
add("ref-after", slot + "\na = slot-box(1)\n_ = a!{value: 2}", "a =~ b", false);
add("ref-mixed", `data Mix: | mix-it(ref x :: Number, y :: Number, ref z :: Number) end
m = mix-it(2, 3, 5)`, `cases (Mix) m:
  | mix-it(ref a, b, ref c) => block:
      m!{x: 9, z: 7}
      (100 * a) + (10 * b) + c
    end
end`, 235);
add("ref-cycle", `data Ring: | tip | link-ring(n :: Number, ref next :: Ring) end
a = link-ring(1, tip)
b = link-ring(1, tip)
_ = a!{next: a}
_ = b!{next: b}`, "a =~ b", true);

const shapes = `data Figure:
  | square-f(n :: Number) with:
    method score(self): self.n * self.n end
  | rect-f(w :: Number, h :: Number) with:
    method score(self): self.w * self.h end
sharing:
  method twice(self): self.score() * 2 end
end`;
add("variant-shared", shapes, "square-f(3).twice() + rect-f(4, 2).twice()", 34);
add("method-detach", shapes + "\nf = rect-f(7, 3).score", "f()", 21);
add("method-override", `data Flag:
  | high-f with:
    method rank(self): 9 end
  | low-f
sharing:
  method rank(self): 1 end
end`, "high-f.rank() - low-f.rank()", 8);
add("method-forward", `data Mark:
  | mark-it(n :: Number)
sharing:
  method read-it(self): later(self) end
end
fun later(m :: Mark) -> Number: m.n + 1 end`, "mark-it(7).read-it()", 8);
add("method-capture", `var offset = 3
data Stamp:
  | stamp(n :: Number)
sharing:
  method read-it(self): self.n + offset end
end
f = stamp(5).read-it
offset := 10`, "f()", 15);
add("method-after-update", shapes, "square-f(3).{n: 4}.twice()", 32);

const point = `data Point:
  | dot-p(x :: Number, y :: Number)
  | disk-p(y :: Number, x :: Number, radius :: Number)
  | no-p
end`;
add("update-original", point + "\na = dot-p(2, 5)\nb = a.{x: 2}",
  "not(a <=> b) and is-dot-p(b) and (a == b)", true);
add("update-layout", point + `
fun move(p :: Point): p.{x: p.x + 1, y: p.y + 2} end`,
  "(move(dot-p(2, 3)) == dot-p(3, 5)) and (move(disk-p(2, 3, 6)) == disk-p(4, 4, 6))", true);
add("update-order", point + `
var trace = 0
fun mark(n :: Number) block:
  trace := (trace * 10) + n
  n
end
p = dot-p(mark(1), 0).{y: mark(2), x: mark(3)}`, "trace", 123);
add("update-share-ref", `data Parcel: | parcel(n :: Number, ref r :: Number) end
a = parcel(1, 2)
b = a.{n: 5}
_ = b!{r: 9}`, "(a!r == 9) and (a.n == 1) and (b.n == 5)", true);

const partial = `data Partial:
  | present-p(x :: Number, ref r :: Number) with:
    method read-it(self, n :: Number): self.x + n end
  | absent-p
end
p :: Partial = absent-p`;
for (const [id, expression] of [
  ["dot", "p.x"], ["bang", "p!r"], ["method", "p.read-it(0)"],
  ["update", "p.{x: 3}"], ["mutate", "p!{r: 3}"],
]) add("missing-" + id, partial, expression, "runtime:field-not-found");

add("non-exhaustive", choice, "cases (Choice) zero-c: | zero-c => 3 end", "type:type-error");
add("wrong-arity", choice, "cases (Choice) two-c(1, 2): | two-c(x) => x | else => 3 end", "type:type-error");
add("missing-ref", slot, "cases (SlotBox) b: | slot-box(x) => x end", "type:type-error");
add("extra-ref", choice, "cases (Choice) one-c(1): | one-c(ref x) => x | else => 0 end", "type:type-error");
add("duplicate-arm", choice, "cases (Choice) zero-c: | zero-c => 1 | zero-c => 2 | else => 3 end",
  "compile:well-formed");
add("update-ref", slot, "b.{value: 5}", "type:type-error");
add("update-unknown", point, "dot-p(2, 3).{z: 7}", "type:type-error");
add("update-wrong-type", point, 'dot-p(2, 3).{x: "bad"}', "type:type-error");

add("missing-detached", partial + "\nf = p.read-it", "7", 7);
add("missing-argument", partial, "p.read-it(1 / 0)", "runtime:div-by-zero");
add("partial-mutation", `include builtin-prims
data Cells: | both-c(ref x :: Number, ref y :: Number) | x-c(ref x :: Number) end
a :: Cells = x-c(1)
b = prim-try-catch(lam(): a!{x: 8, y: 9} end, lam(tag, payload): a end)`, "b!x", 8);

const hook = `var calls = 0
data Rank:
  | copper
  | bronze
  | gold
sharing:
  method _equals(self, other, eq, mode) block:
    calls := calls + 1
    eq(is-gold(self), is-gold(other))
  end
end`;
add("hook-cross", hook + "\nr = copper == bronze", "r and (calls == 1)", true);
add("hook-same", hook + "\nr = copper == copper", "r and (calls == 0)", true);
add("hook-negative", hook + "\nr = copper == gold", "not(r) and (calls == 1)", true);
add("hook-now", hook + "\nr = copper =~ bronze", "r and (calls == 1)", true);
add("hook-nested", hook + "\nr = {copper; gold; copper} == {bronze; bronze; bronze}",
  "not(r) and (calls == 2)", true);
add("hook-plain", "data Metal: | iron | zinc end", "iron == zinc", false);

add("hook-always-mode", hook.replace("eq(is-gold(self), is-gold(other))", 'eq(to-repr(mode), "EqualAlways")'),
  "copper == bronze", true);
add("hook-now-mode", hook.replace("eq(is-gold(self), is-gold(other))", 'eq(to-repr(mode), "EqualNow")'),
  "copper =~ bronze", true);
add("hook-tolerance", hook.replace("eq(is-gold(self), is-gold(other))", "eq(1, 2)"),
  "within-abs(1)(copper, bronze)", true);
add("hook-tolerance-stored", hook.replace("eq(is-gold(self), is-gold(other))", "eq(1, 2)") +
  "\ncmp = within-abs(0)", "cmp(copper, bronze)", false);
add("hook-identity", hook + "\nr = copper <=> bronze", "not(r) and (calls == 0)", true);
add("hook-foreign", hook + "\nr = copper == 1", "not(r) and (calls == 0)", true);
add("hook-poly", `data Ticket<A>:
  | ticket(n :: Number, v :: A)
sharing:
  method _equals(self, other, eq, mode): eq(self.n, other.n) end
end
a :: Any = ticket(7, true)
b :: Any = ticket(7, 8)`, "a == b", true);
add("hook-arity", "data Invalid: | invalid sharing: method _equals(self, other, eq): eq(1, 1) end end",
  "1", "type:type-error");

add("constructor-instantiation", "data Wrap<A>: | wrap-it(v :: A) end", "wrap-it<Number>(3).v", 3);
add("constructor-shadow", choice + "\nc = one-c(6)",
  "let shadow one-c = 3: cases (Choice) c: | one-c(v) => v + one-c | else => 0 end end", 9);
add("constructor-blank", "data Plain: | plain(x, y) end", "plain(1, 2).y", 2);
add("constructor-object", choice, "is-object(one-c)", false);
add("constructor-equality", choice, "one-c <=> one-c", "runtime:equality-failure");
add("predicate-equality", choice, "is-one-c <=> is-one-c", "runtime:equality-failure");
add("ref-tuple", `data Bundle: | bundle(ref pair :: {Number; Number}) end
b = bundle({2; 7})`, `cases (Bundle) b:
  | bundle(ref {x; y}) => block:
      b!{pair: {9; 8}}
      (10 * x) + y
    end
end`, 27);
add("ref-update-id", slot, "b!{value: 8} <=> b", true);
add("type-alias", choice + "\ntype Alias = Choice\nc = one-c(6)", choose.replace("(Choice)", "(Alias)"), 6);
add("repr-ctor", choice, 'to-repr(one-c(7)) == "one-c(7)"', true);
add("no-structural-field", "include builtin-prims\n" + choice, 'has-field(one-c(2), "x")', "type:type-error");
add("no-overload", "data Matrix: | mat sharing: method _times(self, other): 1 end end",
  "mat * mat", "type:type-error");

add("make-method", `data Builder:
  | build-it(n :: Number)
sharing:
  method make2(self, x :: Number, y :: Number): self.n + x + y end
end
builder = build-it(4)`, "[builder: 3, 8]", 15);
add("forward-constructor", `fun later(x :: Number): later-v(x) end
data Later: | later-v(n :: Number) end`, "later(7).n", 7);
add("method-cross", `data Outer:
  | outer-v(t :: Inner)
sharing:
  method run(self): self.t.read-it() end
end
data Inner:
  | inner-v(n :: Number)
sharing:
  method read-it(self): self.n end
end`, "outer-v(inner-v(7)).run()", 7);
add("method-shadow", `offset = 7
data Meter:
  | meter(n :: Number)
sharing:
  method read-it(self): self.n + offset end
end`, "let shadow offset = 11: meter(3).read-it() end", 10);


const colors = `data X:
  | red
  | blue
sharing:
  method _equals(self, other, eq, mode): eq(1, 1) end
end`;
add("early-function", "fun cmp(x :: Any, y :: Any): x == y end\n" + colors, "cmp(red, blue)", true);
add("early-value", "f = equal-always\n" + colors, "f(red, blue)", true);
add("early-lambda", "f = lam(x :: Any, y :: Any): x == y end\n" + colors, "f(red, blue)", true);
const captured = `data D:
  | dd(v :: Number)
sharing:
  method add(self): self.v + a end
end`;
add("tuple-before", "{a; b} = {2; 4}\n" + captured, "dd(3).add()", 5);
add("rec-before", "rec a = 2\n" + captured, "dd(3).add()", 5);
add("alias-gap", `data D1:
  | d1
sharing:
  method m1(self): f(self) end
end
type Alias = D1
data D2:
  | d2(x :: Alias)
sharing:
  method m2(self): self.x.m1() end
end
fun f(x :: D1): 42 end`, "d2(d1).m2()", 42);
add("method-tuple", `data D:
  | dd(x :: Number)
sharing:
  method add(self, {a; b}): self.x + a + b end
end`, "dd(2).add({3;4})", 9);
add("hook-poly-call", `data Cell<A>:
  | cell(p :: A)
sharing:
  method _equals(self, other, eq, mode):
    if is-number(self.p): cell("a")._equals(other, eq, mode) else: eq(1,1) end
  end
end`, "cell(3) == cell(4)", true);
add("hook-reason", colors.replace("eq(1, 1)", String.raw`eq(torepr(eq(1, 2)), "NotEqual(\"\", 1, 2)")`),
  "red == blue", true);
add("hook-unknown", colors.replace("eq(1, 1)",
  String.raw`eq(torepr(eq(lam(): 1 end, lam(): 2 end)), "Unknown(\"Functions cannot be compared for equality\", <function>, <function>)")`),
  "red == blue", true);
add("recursive-shadow", `data D: | d(n :: Number) sharing: method foo(self): self.n end end
rec a = lam(): 1 end
rec f = lam(): a() end
rec shadow a = lam(): 2 end`, "f()", 1);
add("hook-counter", `var hits = 0
data Tag: | a-tag | b-tag sharing: method _equals(self, other, eq, mode) block:
  hits := hits + 1
  eq(0,0)
end end
same = a-tag == a-tag
h = hits
diff = a-tag == b-tag`, "if same and diff: (10 * h) + hits else: 42 end", 1);
add("hook-two", `data Hue: | red | blue sharing: method _equals(self, other, eq, mode): eq(0,0) end end
data Other: | black | white sharing: method _equals(self, other, eq, mode): eq(0,1) end end`,
  "(red == blue) and not(black == white)", true);

const parametric = "data T<A>: | tv(x :: A) end";
const concrete = "data T: | tv(x :: Number) end";
const method = "data T: | tv(x :: Number) sharing: method add(self): self.x + a end end";
add("forward-rec", "rec x = tv(7)\n" + parametric, "x.x", 7);
add("forward-rec-fun", "fun val(): tv(7) end\nrec c = val()\n" + parametric, "c.x", 7);
add("forward-rec-plain", "rec a = f()\n" + concrete + "\nfun f(): tv(3) end", "a.x", "runtime:uninitialized");
add("forward-rec-later", "rec a = b\n" + concrete + "\nrec b = tv(3)", "a.x", "runtime:uninitialized");
add("forward-rec-delayed", "rec a = lam(): b end\n" + concrete + "\nrec b = tv(3)", "a().x", 3);
add("method-rec-after", method + "\nrec a = 2", "tv(3).add()", 5);
add("method-rec-delayed", "rec a = lam(): b end\n" + method.replace(" + a ", " + a() ") + "\nrec b = 5",
  "tv(3).add()", 8);
const box = "data Box: | box(ref x :: Number) end\nb = box(2)";
add("ref-setter", box + "\n_ = ref-set(b.x, 4)", "b!x", 4);
add("ref-anonymous", box, "cases (Box) b: | box(ref _) => b!x end", 2);
add("method-lexical", "a = 3\n" + method + "\nshadow a = 9", "tv(4).add()", 7);

for (const [id, body, expected] of [
  ["callback-value", "eq(eq(1, 2).value1, 1)", true],
  ["callback-reason", 'eq(eq(1, 2).reason, "")', true],
  ["callback-missing", 'eq(eq(1, 1).reason, "")', "runtime:field-not-found"],
  ["callback-update", "eq(eq(1, 2).{value1: 5}.value1, 5)", true],
  ["callback-cases", "cases (EqualityResult) eq(1, 2): | Equal => eq(1, 2) | else => eq(1, 1) end",
    "compile:bad-type-annotation"],
  ["callback-predicate", "eq(is-NotEqual(eq(1, 2)), true)", "type:type-error"],
  ["mode-predicate", "eq(is-EqualAlways(mode), true)", "type:type-error"],
]) add(id, "data X: | a | b sharing: method _equals(self, other, eq, mode): " + body + " end end",
  "a == b", expected);

add("earlier-parameter", "f = lam(a): a end\ndata A: | a end", "f(4)", 4);
add("method-before-rec", "data D: | d sharing: method get(self): a end end\nrec a = 1\nrec shadow a = 2",
  "d.get()", 1);
add("method-between-rec", `rec a = 1
data D: | d sharing: method get(self): a end end
rec shadow a = 2
data E: | e sharing: method get(self): a end end
rec shadow a = 3`, "{d.get(); e.get()}", "{1; 2}");
add("method-between-functions", `rec f = lam(): 2 end
data T: | t sharing: method get(self): f() end end
rec shadow f = lam(): 3 end
data U: | u sharing: method get(self): f() end end
rec shadow f = lam(): 4 end`, "(t.get() * 100) + (u.get() * 10) + f()", 234);

const collision = "data F: | ff(ref f :: Number) sharing: method f(self): 5 end end\na = ff(2)";
add("method-bang", collision, "a!f", 2);
add("method-write", collision + "\n_ = a!{f: 9}", "cases (F) a: | ff(ref n) => n end", 9);
add("method-absent-write", `data F: | ff(ref f :: Number) | gg with: method f(self): 5 end end
a = ff(2)
_ = gg!{f: 1}`, "1", "runtime:field-not-found");
add("named-arrow", "data Stamp<A>: | stamped(v :: A) | blank end",
  "cases (Stamp<((n :: Number) -> Number)>) stamped(lam(y): y + 4 end): | stamped(x) => x(3) | blank => 0 end", 7);
add("negative-pair", "data Stamp: | stamped(v :: Number) | blank end",
  "{cases (Stamp) stamped(7): | stamped(x) => x | blank => 0 end; -1}", "{7; -1}");

module.exports = probes;
