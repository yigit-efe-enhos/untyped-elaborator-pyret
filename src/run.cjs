const { readFileSync } = require("node:fs");
const { spawnSync } = require("node:child_process");
const build = "../.build/reference/lang/build/ts-compiler";
const { staticSurfaceParse } = require(build + "/static/parse");
const { checkWellFormed } = require(build + "/well-formed");
const { jsnums } = require(build + "/interop/js-numbers");

function fail(message) {
  console.error(message);
  process.exit(1);
}

// JavaScript strings are sequences of UTF-16 code units, including lone surrogates.
function units(s) {
  return Array.from({ length: s.length }, (_, i) => s.charCodeAt(i));
}

function number(n) {
  if (jsnums.isExact(n))
    return { num: String(jsnums.numerator(n)), den: String(jsnums.denominator(n)) };
  const bytes = Buffer.alloc(8);
  bytes.writeDoubleBE(jsnums.toFixnum(n));
  return { bits: String(bytes.readBigUInt64BE()) };
}

// Erase simple signatures and explicit type applications. Keep the value expression.
function simpleAnn(a) {
  switch (a.$name) {
    case "a-blank": case "a-any": case "a-name": case "a-type-var": return true;
    case "a-tuple": return a.fields.every(simpleAnn);
    case "a-app": return simpleAnn(a.ann) && a.args.every(simpleAnn);
    case "a-arrow": return a.args.every(simpleAnn) && simpleAnn(a.ret);
    case "a-arrow-argnames":
      return a.args.every(f => f.$name === "a-field" && simpleAnn(f.ann)) && simpleAnn(a.ret);
    case "a-record": return a.fields.every(f => f.$name === "a-field" && simpleAnn(f.ann));
    default: return false;
  }
}

function nominalHead(a) {
  if (!simpleAnn(a)) return;
  while (a.$name === "a-app") a = a.ann;
  if (a.$name === "a-name") return a.id.toname();
}

function encode(n) {
  const node = { tag: n.$name, loc: n.l.format(true) };
  switch (node.tag) {
    case "s-num": return { ...node, ...number(n.n) };
    case "s-frac": case "s-rfrac":
      return { ...node, num: String(n.num), den: String(n.den) };
    case "s-bool": return { ...node, value: n.b };
    case "s-str":
      return { ...node, units: units(n.s) };
    case "s-tuple-bind":
      return { ...node, fields: n.fields.map(encode), alias: n.asName && encode(n.asName) };
    case "s-bind":
      if (!simpleAnn(n.ann)) return { ...node, tag: "annotated binding" };
      return { ...node, name: n.id.$name === "s-underscore" ? null : n.id.toname(), shadows: n.shadows };
    case "s-var": case "s-var-bind":
    case "s-rec": case "s-letrec-bind":
    case "s-let": case "s-let-bind":
      return { ...node, binder: encode(n.name ?? n.b), value: encode(n.value) };
    case "s-let-expr": case "s-letrec":
      return { ...node, binds: n.binds.map(encode), body: encode(n.body) };
    case "s-instantiate":
      return n.params.every(simpleAnn) ? encode(n.expr) : node;
    case "s-lam": case "s-fun": case "s-method": case "s-method-field":
      if (!simpleAnn(n.ann) || n._check) return { ...node, tag: "annotated or checked function" };
      return { ...node,
        ...(node.tag === "s-method-field" ? { nameUnits: units(n.name) } : { name: n.name }),
        args: n.args.map(encode), body: encode(n.body) };
    case "s-type": {
      const target = nominalHead(n.ann);
      if (!target || n.params.some(p => p.toname() === target))
        return { ...node, tag: "type alias" };
      return { ...node, name: n.name.toname(), target, arity: n.params.length };
    }
    case "s-data":
      if (n.mixins.length || n._check) return { ...node, tag: "derived or checked data" };
      return { ...node, name: n.name, arity: n.params.length,
        variants: n.variants.map(encode), sharedMembers: n.sharedMembers.map(encode) };
    case "s-variant": case "s-singleton-variant":
      return { ...node, name: n.name, members: (n.members ?? []).map(encode),
        withMembers: n.withMembers.map(encode) };
    case "s-variant-member":
      return { ...node, ref: n.memberType.$name === "s-mutable", binder: encode(n.bind) };
    case "s-cases": case "s-cases-else": {
      const name = nominalHead(n.typ);
      if (!name) return { ...node, tag: "cases annotation" };
      return { ...node, name, value: encode(n.val),
        branches: n.branches.map(encode), fallback: n._else && encode(n._else) };
    }
    case "s-cases-branch": case "s-singleton-cases-branch":
      return { ...node, name: n.name, args: (n.args ?? []).map(encode), body: encode(n.body) };
    case "s-cases-bind":
      return { ...node, ref: n.fieldType.$name === "s-cases-bind-ref", binder: encode(n.bind) };
    case "s-id": return { ...node, name: n.id.toname() };
    case "s-assign": return { ...node, name: n.id.toname(), value: encode(n.value) };
    case "s-array": return { ...node, values: n.values.map(encode) };
    case "s-construct":
      if (n.modifier.$name !== "s-construct-normal") return { ...node, tag: n.modifier.$name };
      return { ...node, ctor: encode(n.constructorVal), values: n.values.map(encode) };
    case "s-obj": return { ...node, fields: n.fields.map(encode) };
    case "s-extend": case "s-update":
      return { ...node, base: encode(n.supe), fields: n.fields.map(encode) };
    case "s-mutable-field":
      if (!simpleAnn(n.ann)) return { ...node, tag: "annotated mutable field" };
      // fall through
    case "s-data-field": return { ...node, nameUnits: units(n.name), value: encode(n.value) };
    case "s-get-bang": case "s-dot": return { ...node, obj: encode(n.obj), fieldUnits: units(n.field) };
    case "s-app": return { ...node, callee: encode(n._fun), args: n.args.map(encode) };
    case "s-op": return { ...node, op: n.op, left: encode(n.left), right: encode(n.right) };
    case "s-paren": return { ...node, expr: encode(n.expr) };
    case "s-user-block": return { ...node, body: encode(n.body) };
    case "s-block": return { ...node, stmts: n.stmts.map(encode) };
    case "s-tuple": return { ...node, fields: n.fields.map(encode) };
    case "s-tuple-get": return { ...node, tup: encode(n.tup), index: n.index };
    case "s-when": return { ...node, test: encode(n.test), block: encode(n.block) };
    case "s-if": case "s-if-else": case "s-if-pipe": case "s-if-pipe-else":
      return { ...node, branches: n.branches.map(encode), fallback: n._else && encode(n._else) };
    case "s-if-branch": case "s-if-pipe-branch":
      return { ...node, test: encode(n.test), body: encode(n.body) };
    default: return node;
  }
}

const [flag, ...extra] = process.argv.slice(2);
const noPrelude = flag === "--no-prelude";
if ((flag !== undefined && !noPrelude) || extra.length) fail("context: expected [--no-prelude]");

const uri = "interactions";
const source = readFileSync(0, "utf8");
let p;
try {
  p = staticSurfaceParse(source, uri);
} catch (error) {
  fail("parse: " + error.message);
}

const use = p._use;
if (use) {
  if (use.n.toname() !== "static" || use.mod.$name !== "s-const-import" || use.mod.mod !== "empty-context")
    fail("context: " + use.l.format(true) + " unsupported s-use (expected use static empty-context)");
} else if (!noPrelude) {
  fail("context: " + p.l.format(true) + " expected use static empty-context or --no-prelude");
}

const builtinPrims = p.imports.length > 0 && p.imports.every(inc =>
  inc.$name === "s-include" && inc.mod.$name === "s-const-import" && inc.mod.mod === "builtin-prims");
const header = (builtinPrims ? undefined : p.imports[0]) ?? p.provides[0]
  ?? (p._provide.$name !== "s-provide-none" ? p._provide : undefined)
  ?? (p.providedTypes.$name !== "s-provide-types-none" ? p.providedTypes : undefined);
if (header) fail("context: " + header.l.format(true) + " unsupported " + header.$name);

const problem = checkWellFormed(p, true, false).problems?.[0];
if (problem) {
  const loc = problem.expLoc ?? problem.loc ?? problem.l ?? problem.expr?.l ?? p.l;
  fail("well-formed: " + loc.format(true) + " " + problem.$name);
}

const program = { tag: p.$name, loc: p.l.format(true), builtinPrims, context: use?.mod.mod ?? null, block: encode(p.block) };
const run = spawnSync("lake", ["env", "lean", "--run", "../../../../src/Reference.lean"], {
  cwd: __dirname + "/../.build/reference/lang/formal",
  input: JSON.stringify({ uri, source, noPrelude, program }),
  stdio: ["pipe", "inherit", "inherit"],
});
if (run.error) fail("runner: " + run.error.message);
process.exitCode = run.status ?? 1;
