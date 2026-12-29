// Focused checks on the upstream repairs; run from the archived lang directory
// after building the diagnostic compiler and sp-cli (see corpus/replay.sh).
const fs = require("node:fs");
const { typed, untypedElaborator, observe, serialize } = require("./run.cjs");
const probes = [];
const add = (id, source, expected) => probes.push({ id, source, expected });

const rel = "a = {1; 0}\n";
for (const ann of ["", " :: {Any; Number}"])
  for (const stored of [false, true])
    add("relative-" + (ann ? "any" : "plain") + (stored ? "-stored" : "-direct"),
      rel + "b" + ann + " = {10; 1}\n" +
      (stored ? "cmp = within-rel(2)\ncmp(a,b)" : "within-rel(2)(a,b)"), "value:false");
const methods = "o = {method m(self): 1 end}\np = {m: lam(): 1 end}\n";
add("method-function", methods + "within-abs(1)(o,p)", "value:false");
add("method-function-stored", methods + "cmp = within-abs(1)\ncmp(o,p)", "value:false");
add("relative-record-fields", "within-rel(2)({x:1,y:0}, {y:1,x:10})", "value:false");
const cyc = "include builtin-prims\nv = prim-try-catch(lam(): raise(1) end, lam(t,p): p end)\n" +
  "a = [raw-array: v,v]\nb = [raw-array: v,v]\n_ = raw-array-set(a,0,a)\n_ = raw-array-set(b,0,b)\n";
add("cycle-equal", cyc + "within-abs-now(0)(a,b)", "value:true");
add("cycle-unequal", cyc + "_ = raw-array-set(a,1,2)\nwithin-abs-now(0)(a,b)", "value:false");
const row = `var recv-evals = 0
r = {
  new-row: {
    make0: lam(): 100 end,
    make1: lam(x :: Number) -> Number: 100 + x end,
    make5: lam(a,b,c,d,e): a + b + c + d + e end,
    make: lam(arr :: RawArray<Number>) -> Number: raw-array-length(arr) * 10 end
  },
  method row(self, _x :: Number) -> Number: 42 end
}
fun get-r() block:
  recv-evals := recv-evals + 1
  r
end
fun via-param(obj): [obj.new-row: 1] end
`;
add("new-row-0", row + "[r.new-row:]", "value:100");
add("new-row-1", row + "[r.new-row: 1]", "value:101");
add("new-row-5", row + "[r.new-row: 1,2,3,4,5]", "value:15");
add("new-row-6", row + "[r.new-row: 1,2,3,4,5,6]", "value:60");
add("new-row-alias", row + "ctor = r.new-row\n[ctor: 1]", "value:101");
add("new-row-param", row + "via-param(r)", "value:101");
add("new-row-eval-once", row + "_ = [get-r().new-row: 5]\n_ = [get-r().new-row: 1,2,3,4,5,6]\nrecv-evals", "value:2");
add("new-row-missing", "r = {method row(s,a): a end}\n[r.new-row: 4]", "rejected");
const units = 'p16 = "\\uDBF6\\uDC00"\nlone = "\\uD800"\n';
add("utf16-append", units + 'string-append("\\uDBF6", "\\uDC00") == p16', "value:true");
add("utf16-characters", units + '(string-char-at(p16,0) == "\\uDBF6") and (string-char-at(p16,1) == "\\uDC00")', "value:true");
add("utf16-codepoint", units + "string-to-code-point(lone)", "value:55296");
add("utf16-from-codepoint", units + "string-from-code-point(55296) == lone", "value:true");
add("utf16-field-check", 'include builtin-prims\nhas-field({x:1}, "\\uD800")', "value:false");
add("utf16-case", 'string-to-upper("\\uDBF6\\uDC00a\\uD800\\uD801\\uDC28") == "\\uDBF6\\uDC00A\\uD800\\uD801\\uDC00"', "value:true");
// Handler and protected result types must agree; the rejected form remains a control.
add("caught-tag-type-control", 'include builtin-prims\nprim-try-catch(lam(): 1 / 0 end, lam(t,p): t == "div-by-zero" end)', "rejected");
add("caught-tag", 'include builtin-prims\nprim-try-catch(lam(): (1 / 0) == 1 end, lam(t,p): t == "div-by-zero" end)', "value:true");
add("caught-user-payload", 'include builtin-prims\nprim-try-catch(lam(): raise("payload") end, lam(t,p): p == "payload" end)', "value:true");
add("caught-initializer", 'include builtin-prims\nprim-try-catch(lam(): letrec x = x: x end end, lam(t,p): p == "uninitialized" end)', "value:true");
add("sqrt-positive", "num-sqrt(2 / num-expt(10,620)) > ~0", "value:true");
add("sqrt-underflow", "num-sqrt(2 / num-expt(10,700))", "value:rough-bits:0");
add("sqrt-overflow-tag", 'include builtin-prims\nprim-try-catch(lam(): num-to-string(num-sqrt(2 * num-expt(10,700))) end, lam(t,p): t end) == "roughnum-overflow"', "value:true");

async function main() {
  const dir = fs.mkdtempSync("comparison/runtime-probes-");
  let checked = 0, excluded = 0, same = 0, mismatch = 0, incomplete = 0, unexpected = 0;
  for (const test of probes) {
    const raw = {};
    const [js, lean] = await typed(test.source, raw);
    const ref = await observe(raw, "reference", () => untypedElaborator(test.source, raw));
    const results = [js, lean, ref];
    fs.writeFileSync(dir + "/" + test.id + ".json", serialize({ test, results, raw }));
    const rejected = (raw.staticFailure && js === lean && /^(type|compile):/.test(lean)) ||
      (raw.check?.ok === false && lean === "check:rejected");
    if (rejected) {
      excluded++;
      if (test.expected !== "rejected") unexpected++;
    } else if (raw.check?.ok !== true || raw.lean?.kind !== "done" ||
               !results.every(x => /^(value|runtime|translation):.+$/.test(x))) incomplete++;
    else {
      checked++;
      if (js === lean && lean === ref) same++;
      else mismatch++;
      if (results.some(x => x !== test.expected)) unexpected++;
    }
    console.log(test.id, ...results, "expected", test.expected);
  }
  console.log({ checked, excluded, same, mismatch, incomplete, unexpected }, "logs:", dir);
  process.exitCode = incomplete || !checked ? 2 : mismatch || unexpected ? 1 : 0;
}
main().catch(e => { console.error(e); process.exitCode = 2; });
