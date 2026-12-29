import Lean.Data.Json
import StaticPyret.Modules

open Lean (Json)
open StaticPyret

/-
Represent a source binder
loc: preserve the binder's source location
name: variable name (anonymous binders (_) are represented by none)
shadows: flag indicating whether shadow was explicitly specified
-/
structure Binder where
  loc : String
  name : Option String
  shadows : Bool
  deriving Inhabited

inductive Pattern where
  | bind (root : Binder) (fields : List Pattern)
  deriving Inhabited

private def Pattern.root : Pattern → Binder
  | .bind b _ => b

/-
Represent a source object member
name: field name
value: field initializer or method
isMutable: flag indicating whether ref was explicitly specified
-/
structure Member (α : Type) where
  name : PString
  value : α
  isMutable : Bool

/-
Represent a source datatype variant
name: variant name
singleton: flag distinguishing a singleton from a constructor with zero or more arguments
fields: field names paired with a flag indicating whether ref was explicitly specified
methods: method names paired with their definitions
-/
structure Variant (α : Type) where
  name : String
  singleton : Bool
  fields : List (String × Bool)
  methods : List (PString × α)

/-
Represent a source datatype declaration
loc: source location
name: datatype name
id: index of the datatype in Core's datatype declarations
arity: number of type parameters
variants: variants declared by the datatype
shared: methods shared across all variants
precedingRec: number of recursive bindings preceding the declaration within its recursive group
-/
structure DataDef (α : Type) where
  loc : String
  name : String
  id : Nat
  arity : Nat
  variants : List (Variant α)
  shared : List (PString × α)
  precedingRec : Nat

/-
Represent a source cases branch
name: variant name
singleton: flag indicating whether the branch matches a singleton variant
args: patterns paired with a flag indicating whether ref was explicitly specified
body: expression evaluated when the branch matches
-/
structure Arm (α : Type) where
  name : String
  singleton : Bool
  args : List (Pattern × Bool)
  body : α

/-
Representation of Pyret source syntax in Lean based on the parser's AST (ast.ts)
Preserves source constructs where possible and defers Core-specific decisions (e.g. + → numAdd) to translation

Decisions:
Exact numbers → numerator and denominator (integers have denominator 1)
Rough literals → IEEE 754 binary64 bits
Rough fractions → numerator and denominator with rough = true

Parentheses → preserved until the mixed-operator check

Methods → first argument stored separately as the receiver (bound on projection)
-/
inductive Surface where
  | rational (loc : String) (num : Int) (den : Nat) (rough : Bool)
  | rough (loc : String) (bits : UInt64)
  | bool (value : Bool)
  | str (value : PString)
  | name (loc id : String)
  | holeArg (index : Nat)
  | binding (binder : Pattern) (value : Surface)
  | variable_ (binder : Binder) (value : Surface)
  | assign (loc name : String) (value : Surface)
  | array (values : List Surface)
  | construct (ctor : Surface) (values : List Surface)
  | alias (loc name target : String)
  | dataDef (decl : DataDef Surface)
  | casesExpr (loc name : String) (value : Surface) (arms : List (Arm Surface)) (fallback : Option Surface)
  | object (fields : List (Member Surface))
  | method (receiver : Pattern) (args : List Pattern) (body : Surface)
  | field (obj : Surface) (key : PString) (bang : Bool)
  | extend (base : Surface) (fields : List (Member Surface))
  | update (base : Surface) (fields : List (Member Surface))
  | recursive (binder : Binder) (value : Surface)
  | letrecExpr (loc : String) (defs : List Surface) (body : Surface)
  | lambda (args : List Pattern) (body : Surface)
  | app (loc : String) (callee : Surface) (args : List Surface)
  | binary (loc op : String) (left right : Surface)
  | group (inner : Surface)
  | userBlock (body : Surface)
  | block (loc : String) (stmts : List Surface)
  | tuple (fields : List Surface)
  | project (tup : Surface) (index : Nat)
  | when_ (test body : Surface)
  | branches (kind : String) (arms : List (Surface × Surface)) (fallback : Option Surface)
  | unsupported (loc tag : String)
  deriving Inhabited

abbrev Result := Except String

/- JSON AST binder → Binder -/
private def decodeBinder (j : Json) : Result Binder := do
  let tag ← j.getObjValAs? String "tag"
  let loc ← j.getObjValAs? String "loc"
  unless tag == "s-bind" do throw s!"{loc} unsupported {tag}"
  return ⟨loc, ← j.getObjValAs? (Option String) "name", ← j.getObjValAs? Bool "shadows"⟩

/- JSON AST binding pattern → Pattern -/
private partial def decodePattern (j : Json) : Result Pattern := do
  if (← j.getObjValAs? String "tag") != "s-tuple-bind" then return .bind (← decodeBinder j) []
  let root ← match j.getObjVal? "alias" with
    | .ok alias => decodeBinder alias
    | .error _ => pure (Binder.mk (← j.getObjValAs? String "loc") none false)
  return .bind root (← (← j.getObjValAs? (List Json) "fields").mapM decodePattern)


private def ungroup : Surface → Surface
  | .group inner => ungroup inner
  | e => e

/-
Expressions w/ underscore placeholders →  lambdas

Decisions:
Defer evaluation of all other operands (including the callee) until the generated function is called following Static Pyret (Pyret too agrees)
-/
private def sectionExpr (loc : String) (parts : List Surface)
    (assemble : List Surface → Surface) : Surface := Id.run do
  let mut count := 0
  let mut out := []
  for part in parts do
    if let .name _ "_" := ungroup part then
      out := Surface.holeArg count :: out
      count := count + 1
    else out := part :: out
  let body := assemble out.reverse
  if count == 0 then return body
  return .lambda (List.replicate count (.bind ⟨loc, none, false⟩ [])) body

/- Decode UTF-16 units directly into Core's PString representation. -/
private def decodeUnits (j : Json) (key : String) : Result PString := do
  let units ← j.getObjValAs? (Array Nat) key
  if units.any (· > 0xFFFF) then
    throw s!"{← j.getObjValAs? String "loc"} invalid UTF-16 unit"
  return ⟨units.map Nat.toUInt16⟩

/-
JSON AST node → Surface + Core datatype declarations

Decision:
Preserve the tag and location of unsupported constructs so translation can reject them separately from decoding errors (see the fallback case)
Assign datatype indices and register runtime layouts during decoding (we could also have collected them in a separate pass over Surface before translation)
-/
private partial def decodeNode (j : Json) (asCallee := false) : StateT Adts Result Surface := do
  let field := j.getObjVal?
  let tag ← j.getObjValAs? String "tag"
  let loc ← j.getObjValAs? String "loc"
  let child := fun key => do decodeNode (← field key)
  let children := fun key => do (← j.getObjValAs? (List Json) key).mapM (decodeNode ·)
  match tag with
  | "s-num" | "s-frac" | "s-rfrac" =>
    if tag == "s-num" && (field "bits").isOk then
      let some bits := (← j.getObjValAs? String "bits").toNat?
        | throw s!"{loc} invalid bits"
      unless bits < 2^64 do throw s!"{loc} invalid bits"
      return .rough loc bits.toUInt64
    let some n := (← j.getObjValAs? String "num").toInt? | throw s!"{loc} invalid numerator"
    let some d := (← j.getObjValAs? String "den").toNat? | throw s!"{loc} invalid denominator"
    return .rational loc n d (tag == "s-rfrac")
  | "s-str" =>
    return .str (← decodeUnits j "units")
  | "s-bool" => return .bool (← j.getObjValAs? Bool "value")
  | "s-let" | "s-let-bind" => return .binding (← decodePattern (← field "binder")) (← child "value")
  | "s-var" | "s-var-bind" => return .variable_ (← decodeBinder (← field "binder")) (← child "value")
  | "s-assign" => return .assign loc (← j.getObjValAs? String "name") (← child "value")
  | "s-array" => return .array (← children "values")
  | "s-construct" => return .construct (← child "ctor") (← children "values")
  | "s-type" =>
    return .alias loc (← j.getObjValAs? String "name") (← j.getObjValAs? String "target")
  | "s-data" =>
    let name ← j.getObjValAs? String "name"
    let arity ← j.getObjValAs? Nat "arity"
    let methods := fun (obj : Json) key => do
      (← obj.getObjValAs? (List Json) key).mapM fun m => do
        unless (← m.getObjValAs? String "tag") == "s-method-field" do throw s!"{loc} expected method"
        let key ← decodeUnits m "nameUnits"
        return (key, ← decodeNode m)
    let variants ← (← j.getObjValAs? (List Json) "variants").mapM fun v => do
      let kind ← v.getObjValAs? String "tag"
      unless ["s-singleton-variant", "s-variant"].contains kind do throw s!"{loc} invalid variant"
      let fields ← (← v.getObjValAs? (List Json) "members").mapM fun f => do
        unless (← f.getObjValAs? String "tag") == "s-variant-member" do throw s!"{loc} invalid field"
        let b ← decodeBinder (← f.getObjVal? "binder")
        let some key := b.name | throw s!"{loc} unnamed field"
        return (key, ← f.getObjValAs? Bool "ref")
      return Variant.mk (← v.getObjValAs? String "name") (kind == "s-singleton-variant")
        fields (← methods v "withMembers")
    let shared ← methods j "sharedMembers"
    let id := (← get).length
    let layout : AdtDecl := {
      name, variances := List.replicate arity .inv
      variants := variants.map fun v =>
        ⟨v.name, v.singleton, v.fields.map fun (key, mutable) => (key, if mutable then .ref .top else .top)⟩ }
    modify (· ++ [layout])
    return .dataDef ⟨loc, name, id, arity, variants, shared, 0⟩
  | "s-cases" | "s-cases-else" =>
    let value ← child "value"
    let arms ← (← j.getObjValAs? (List Json) "branches").mapM fun arm => do
      let kind ← arm.getObjValAs? String "tag"
      unless ["s-singleton-cases-branch", "s-cases-branch"].contains kind do throw s!"{loc} invalid arm"
      let args ← (← arm.getObjValAs? (List Json) "args").mapM fun arg => do
        unless (← arg.getObjValAs? String "tag") == "s-cases-bind" do throw s!"{loc} invalid pattern"
        return (← decodePattern (← arg.getObjVal? "binder"), ← arg.getObjValAs? Bool "ref")
      return Arm.mk (← arm.getObjValAs? String "name") (kind == "s-singleton-cases-branch")
        args (← decodeNode (← arm.getObjVal? "body"))
    let fallback ← if tag.endsWith "-else" then some <$> child "fallback" else pure none
    return .casesExpr loc (← j.getObjValAs? String "name") value arms fallback
  | "s-method" | "s-method-field" =>
    let receiver :: args ← (← j.getObjValAs? (List Json) "args").mapM (fun arg => do return ← decodePattern arg)
      | throw s!"{loc} method needs a receiver"
    return .method receiver args (← child "body")
  | "s-obj" | "s-extend" | "s-update" =>
    let members ← (← j.getObjValAs? (List Json) "fields").mapM fun f => do
      let kind ← f.getObjValAs? String "tag"
      if tag == "s-update" && kind != "s-data-field" then throw s!"{loc} expected a value field"
      let value ← match kind with
        | "s-method-field" => decodeNode f
        | "s-data-field" | "s-mutable-field" => decodeNode (← f.getObjVal? "value")
        | _ => throw s!"{loc} unsupported {kind}"
      return Member.mk (← decodeUnits f "nameUnits") value (kind == "s-mutable-field")
    if tag == "s-obj" then return .object members
    return sectionExpr loc [← child "base"] fun parts =>
      if tag == "s-update" then .update parts.head! members else .extend parts.head! members
  | "s-dot" | "s-get-bang" =>
    let obj ← child "obj"
    let key ← decodeUnits j "fieldUnits"
    if asCallee && tag == "s-dot" then return .field obj key false
    return sectionExpr loc [obj] fun parts => .field parts.head! key (tag == "s-get-bang")
  | "s-rec" | "s-letrec-bind" => return .recursive (← decodeBinder (← field "binder")) (← child "value")
  | "s-letrec" => return .letrecExpr loc (← children "binds") (← child "body")
  | "s-let-expr" => return .block loc ((← children "binds") ++ [← child "body"])
  | "s-id" => return .name loc (← j.getObjValAs? String "name")
  | "s-lam" | "s-fun" =>
    let args ← (← j.getObjValAs? (List Json) "args").mapM (fun arg => do return ← decodePattern arg)
    let fn := Surface.lambda args (← child "body")
    if tag == "s-fun" then return .recursive ⟨loc, some (← j.getObjValAs? String "name"), false⟩ fn
    return fn
  | "s-app" =>
    let fn ← decodeNode (← field "callee") true
    let args ← children "args"
    if let .field obj key false := ungroup fn then
      return sectionExpr loc (obj :: args) fun parts =>
        .app loc (.field parts.head! key false) parts.tail
    return sectionExpr loc (fn :: args) fun parts => .app loc parts.head! parts.tail
  | "s-op" =>
    let op ← j.getObjValAs? String "op"
    return sectionExpr loc [← child "left", ← child "right"] fun parts =>
      .binary loc op parts[0]! parts[1]!
  | "s-paren" => return .group (← decodeNode (← field "expr") asCallee)
  | "s-user-block" => return .userBlock (← child "body")
  | "s-block" => return .block loc (← children "stmts")
  | "s-tuple" => return .tuple (← children "fields")
  | "s-tuple-get" =>
    let idx ← j.getObjValAs? Nat "index"
    return sectionExpr loc [← child "tup"] fun parts => .project parts.head! idx
  | "s-when" => return .when_ (← child "test") (← child "block")
  | "s-if" | "s-if-else" | "s-if-pipe" | "s-if-pipe-else" =>
    let ask := tag.startsWith "s-if-pipe"
    let arms ← (← j.getObjValAs? (List Json) "branches").mapM fun b => do
      unless (← b.getObjValAs? String "tag") == (if ask then "s-if-pipe-branch" else "s-if-branch") do
        throw s!"{loc} invalid branch"
      return (← decodeNode (← b.getObjVal? "test"), ← decodeNode (← b.getObjVal? "body"))
    let fallback ← if tag.endsWith "-else" then some <$> child "fallback" else pure none
    if arms.isEmpty then throw s!"{loc} missing branches"
    if !ask && arms.length == 1 && fallback.isNone then throw s!"{loc} single-branch-if"
    return .branches (if ask then "ask" else "if") arms fallback
  | _ => return .unsupported loc tag

/-
Represent the source program's compilation context

globals: flag for whether global bindings are available
builtinPrims: flag for whether builtin-prims was explicitly included
-/
structure SourceContext where
  globals : Bool
  builtinPrims : Bool
  layouts : Adts

/-
Initial Adts × JSON packet → SourceContext × Surface

Temporary (slightly changed limitatiom from previous milestone ~ still limiation):
Validate the supported contexts and record whether builtin-prims was included
Remains as such until I implement modules/imports/preludes support
-/
def decode (initial : Adts) (packet : Json) : Result (SourceContext × Surface) := do
  let _ ← packet.getObjValAs? String "source"
  unless (← packet.getObjValAs? String "uri") == "interactions" do throw "invalid context"
  let program ← packet.getObjVal? "program"
  unless (← program.getObjValAs? String "tag") == "s-program" do throw "expected s-program"
  let noPrelude ← packet.getObjValAs? Bool "noPrelude"
  let ctx ← match ← program.getObjValAs? (Option String) "context" with
    | some "empty-context" => pure false
    | none => if noPrelude then pure true else throw "invalid context"
    | _ => throw "invalid context"
  let (block, layouts) ← (decodeNode (← program.getObjVal? "block")).run initial
  unless block matches .block .. do throw "expected s-block"
  let prims ← program.getObjValAs? Bool "builtinPrims"
  return (⟨ctx, prims, layouts⟩, block)


/-
Pyret builtin name → Option Prim

Decisions:
Reuse Core's primitive name mapping with explicit aliases + an allowlist (subset of GLOBAL_BUILTINS).

Consult this list after resolving locals in the selected context.
-/
private def builtin : String → Option Prim
  | "not" => some .boolNot
  | "less" => some .valLt
  | "greater" => some .valGt
  | "tostring" => some .toString
  | "torepr" => some .toRepr
  | "roughly-equal-always" => some .roughlyEqual
  | "num-to-rational" => some .numExact
  | "num-tostring" => some .numToString
  | "string-get-index" => some .strFind
  | "string-toupper" => some .strToUpper
  | "string-tolower" => some .strToLower
  | "string-isnumber" => some .strIsNumber
  | name => do
    let wire := if name.startsWith "string-" then "str-" ++ (name.drop 7).toString else name
    let p ← Prim.fromWireName? wire
    match p with
    | .numEqual | .numMax | .numMin | .numAbs | .numSqr | .numSqrt
    | .numSin | .numCos | .numTan | .numAsin | .numAcos | .numAtan | .numAtan2
    | .numExp | .numLog | .numExpt | .numModulo | .numRemainder
    | .numFloor | .numCeiling | .numTruncate | .numRound | .numRoundEven
    | .numFloorDigits | .numCeilingDigits | .numTruncateDigits | .numRoundDigits | .numRoundEvenDigits
    | .numFloorPlace | .numCeilingPlace | .numTruncatePlace | .numRoundPlace | .numRoundEvenPlace
    | .numExact | .numToRoughnum | .numToFixnum | .numToString | .numToStringDigits
    | .numIsInteger | .numIsRational | .numIsRoughnum | .numIsFixnum
    | .numIsPositive | .numIsNegative | .numIsNonPositive | .numIsNonNegative
    | .equalAlways | .equalNow | .identical | .roughlyEqual | .roughlyEqualNow | .toString | .toRepr
    | .isBoolean | .isNumber | .isString | .isNothing | .isFunction | .isTuple
    | .isObject | .isTable | .isRow | .isRawArray | .isRef => some p
    | .strAppend | .strEqual | .strLength | .strRepeat | .strSubstring | .strCharAt
    | .strReplace | .strContains | .strStartsWith | .strEndsWith | .strIndexOf | .strFind
    | .strToUpper | .strToLower | .strIsNumber | .strToCodePoint | .strFromCodePoint =>
      if name.startsWith "string-" then some p else none
    | _ => none

private def booleanRhs (rhs : Expr) : Expr :=
  .asTag .bool rhs (.raise (.lit (.str "Expected Boolean on the right of and/or")))

/-
Float → Core rough number literal
-/
private def roughLiteral (loc : String) (f : Float) : Result Expr := do
  if f.isNaN || f.isInf then throw s!"{loc} nonfinite rough literal"
  return .lit (.num (.rough f.toBits))

/-
Determine how a binding's value is accessed
direct:  read the value directly
forward: dereference an internal cell
writable: read a var cell, also a valid assignment target
-/
inductive Access where
  | direct | forward | writable

/-
Represent a lexical binding slot
name: binding name (if not anonymous)
access: mechanism used to access the binding's value
-/
structure Slot where
  name : Option String
  access : Access
/-
Distinguish the source of a recursive binding group
declarations: consecutive recursive declarations within a block
explicitLetrec: bindings introduced by an explicit letrec expression
-/
inductive GroupKind where
  | declarations | explicitLetrec
  deriving BEq

/-
Represent the lexical environment during translation
context: source context and Core datatype layouts
slots: ordered list (w.r.t Core de Bruijn indices) of binding names and their access mechanisms
dataDefs: datatype declarations and aliases available in scope
constants: names paired with their corresponding Core expressions
forwardData: constructor and predicate bindings available for forward references
methods: datatype index + method name + global definition index + method arity
hasHooks: flag indicating whether the program declares custom equality hooks
writableGlobals: global indices corresponding to mutable bindings

Notably anonymous bindings still occupy a slot
-/
structure Scope where
  context : SourceContext
  slots : List Slot := []
  dataDefs : List (DataDef Surface) := []
  constants : List (String × Expr) := []
  forwardData : List (String × Expr) := []
  methods : List (Nat × PString × Nat × Nat) := []
  hasHooks : Bool := false
  writableGlobals : List Nat := []

private def Scope.resolve (s : Scope) (name : String) : Option (Slot × Nat) :=
  s.slots.zipIdx.find? fun (slot, _) => slot.name == some name

private def Scope.lookup (s : Scope) (name : String) : Option Expr := do
  let some (slot, i) := s.resolve name | s.constants.lookup name <|> s.forwardData.lookup name
  match slot.access with
  | .direct => return .bvar i
  | .forward | .writable => return .deref (.bvar i)

private def tolerance (name : String) : Option Prim := do
  guard (["within", "within-now", "within-abs", "within-abs-now", "within-rel",
    "within-rel-now", "num-within", "num-within-abs", "num-within-rel"].contains name)
  Prim.fromWireName? (name ++ "3")

/-
Decision:
Use Core's general equality step for structural tolerance comparisons
Reuse the same traversal for structural equality when custom equality hooks are present
Preserve the equality protocol's variant and field names since custom equality methods can observe them

Notably numeric tolerance comparisons continue to use Core primitives

Temporary (defered untill):
Implement the equality traversal here
Remains as such until I implement module support and can reuse equality.arr
-/
namespace Tolerance

private def decl (name : PString) (variants : List (PString × List PString)) : AdtDecl :=
  { name, variances := [], variants := variants.map fun (tag, fields) =>
      ⟨tag, fields.isEmpty, fields.map (·, .top)⟩ }

def adts : Adts := [
  decl "_EqStep" [("_eq-step-done", ["result"]),
                  ("_eq-step-children", ["track-cycle", "post-unk", "lefts", "rights"]),
                  ("_eq-step-hook", ["invoke"])],
  decl "EqualityResult" [("Equal", []), ("NotEqual", ["reason", "value1", "value2"]),
                         ("Unknown", ["reason", "value1", "value2"])],
  decl "EqualityMode" [("EqualAlways", []), ("EqualNow", [])]]

private def num (n : Nat) : Expr := .lit (.num (mkExact n 1))
private def eq (x y : Expr) : Expr := .primApp .numEqual [x, y]
private def equal : Expr := .adtCtor 1 0 [] none []

private def scan : Expr :=
  let child := fun i => Expr.rawArrayGet (.bvar i) (.bvar 2)
  let result := Expr.app (.bvar 6) [child 0, child 1, .bvar 3]
  let first := Expr.if_ (.isVariant 1 2 (.bvar 5)) (.bvar 5) (.bvar 0)
  let more := Expr.app (.bvar 8) [.bvar 1, .bvar 2, .primApp .numAdd [.bvar 3, num 1],
                                  .bvar 4, first, .bvar 6]
  let finish := Expr.if_ (.isVariant 1 2 (.bvar 4)) (.bvar 4) (.bvar 5)
  .if_ (eq (.bvar 2) (.rawArrayLen (.bvar 0))) finish
    (.let_ .top result (.if_ (.isVariant 1 1 (.bvar 0)) (.bvar 0) more))

private def extend (base : Nat) : Expr :=
  let previous := Expr.app (.bvar (base + 4)) [.bvar 0, .bvar 1]
  let same := fun i j => Expr.primApp .identical [.bvar i, .bvar j]
  let hit := Expr.if_ (same 0 (base + 2)) (same 1 (base + 3)) (.lit (.bool false))
  .lam [.top, .top] (.if_ hit (.lit (.bool true)) previous)

private def children : Expr :=
  let fallback := Expr.if_ (.primApp .strEqual [.bvar 1, .lit (.str "")]) equal
    (.adtCtor 1 2 [] none [.bvar 1, .bvar 4, .bvar 5])
  let run := fun seen => Expr.app (.bvar 8) [.bvar 2, .bvar 3, num 0, seen, equal, fallback]
  .if_ (.bvar 0) (.if_ (.app (.bvar 6) [.bvar 4, .bvar 5]) equal (run (extend 4)))
    (run (.bvar 6))

private def hook (now : Bool) : Expr :=
  let mode := Expr.adtCtor 2 (if now then 1 else 0) [] none []
  let cb := Expr.lam [.top, .top] (.app (.bvar 6) [.bvar 0, .bvar 1, extend 3])
  .if_ (.app (.bvar 3) [.bvar 1, .bvar 2]) equal (.app (.bvar 0) [cb, mode])

def comparator (now : Bool) (kind : Nat) : Expr :=
  let step := Expr.eqStep 0 1 2 [.bvar 0, .bvar 1, .lit (.bool now), num kind, .bvar 5]
  let visit := Expr.cases_ 0 [] .top step [(0, .bvar 0), (1, children), (2, hook now)] none
  let start := Expr.app (.bvar 2) [.bvar 0, .bvar 1, .lam [.top, .top] (.lit (.bool false))]
  let reason := Expr.if_ (.primApp .strEqual [.bvar 0, .lit (.str "")])
    (.lit (.str "Values cannot be compared for equality")) (.bvar 0)
  let answer := Expr.cases_ 1 [] .bool start
    [(0, .lit (.bool true)), (1, .lit (.bool false)), (2, .primApp .raiseEqualityFailure [reason])] none
  .letrec [([], List.replicate 3 .top, .top), ([], List.replicate 6 .top, .top)]
    [visit, scan] (.lam [.top, .top] answer)

def equality (now rough : Bool) : Expr :=
  let tol := if rough then Expr.lit (.num (mkExact 1 1000000)) else num 0
  .let_ .top tol (comparator now (if rough then 1 else 0))

end Tolerance

private def primitive (ctx : Scope) (p : Prim) (args : List Expr) : Expr :=
  if ctx.hasHooks then
    match p with
    | .equalAlways | .equalNow | .roughlyEqual | .roughlyEqualNow | .notEqualAlways =>
      let now := p == .equalNow || p == .roughlyEqualNow
      let rough := p == .roughlyEqual || p == .roughlyEqualNow
      let test := Expr.app (Tolerance.equality now rough) args
      if p == .notEqualAlways then .primApp .boolNot [test] else test
    | _ => .primApp p args
  else .primApp p args

/-
Binary operator + translated operands → Core expression

Decisions:
Arithmetic and ordering → numeric primitives following current Static Pyret behavior
Equality → generic primitives to remain independent of type inference
=~ → equalNow following Static Pyret and Pyret
-/
private def binary (ctx : Scope) (loc op : String) (a b : Expr) : Result Expr := do
  let strict := fun p => primitive ctx p [a, b]
  match op with
  | "op+" => return strict .numAdd
  | "op-" => return strict .numSub
  | "op*" => return strict .numMul
  | "op/" => return strict .numDiv
  | "op<" => return strict .numLt
  | "op<=" => return strict .numLe
  | "op>" => return strict .numGt
  | "op>=" => return strict .numGe
  | "op==" => return strict .equalAlways
  | "op<>" => return strict .notEqualAlways
  | "op<=>" => return strict .identical
  | "opand" => return .if_ a (booleanRhs b) (.lit (.bool false))
  | "opor" => return .if_ a (.lit (.bool true)) (booleanRhs b)
  | "op=~" => return strict .equalNow
  | _ => throw s!"{loc} unsupported {op}"

/-
Tolerance primitive × tolerance expression → Core comparator

Decision:
Reject invalid tolerances even if the comparator is never called following Static Pyret
-/
private def comparator (p : Prim) (tol : Expr) : Expr :=
  let fn := match isStructWithin3Prim p with
    | none => Expr.lam [.top, .top] (.primApp p [.bvar 2, .bvar 0, .bvar 1])
    | some now =>
      let kind := match p with
        | .withinAbs3 | .withinAbsNow3 => 2
        | .withinRel3 | .withinRelNow3 => 3
        | _ => 1
      Tolerance.comparator now kind
  .let_ .top (.primApp .checkNonNegTol [tol]) fn

/-
Builtin name → optional Core function
-/
private def effectFunction : String → Option Expr
  | "raise" => some (.lam [.top] (.raise (.bvar 0)))
  | "ref-get" => some (.lam [.top] (.deref (.bvar 0)))
  | "ref-set" => some (.lam [.top, .top] (.setRef (.bvar 0) (.bvar 1)))
  | "raw-array-of" => some (.lam [.top, .top] (.rawArrayOf .top (.bvar 0) (.bvar 1)))
  | "raw-array-get" => some (.lam [.top, .top] (.rawArrayGet (.bvar 0) (.bvar 1)))
  | "raw-array-set" => some (.lam [.top, .top, .top] (.rawArraySet (.bvar 0) (.bvar 1) (.bvar 2)))
  | "raw-array-length" => some (.lam [.top] (.rawArrayLen (.bvar 0)))
  | _ => none

private def Scope.bound (s : Scope) (name : String) : Bool :=
  (s.resolve name).isSome || (s.constants.lookup name).isSome ||
  (s.context.builtinPrims && ["prim-try-catch", "prim-table-empty-from-row", "has-field", "str-parse-num"].contains name) ||
  (s.context.globals && (name == "nothing" || (builtin name).isSome || (tolerance name).isSome ||
    (effectFunction name).isSome || name == "raw-array" ||
    ["print", "display", "print-error", "display-error", "time-now"].contains name))

private def Scope.push (s : Scope) (b : Binder) (access := Access.direct) : Result Scope := do
  if let some name := b.name then
    if !b.shadows && s.bound name then throw s!"{b.loc} shadowing {name} requires shadow"
  return { s with slots := { name := b.name, access } :: s.slots }

private def Scope.frame (s : Scope) (bs : List Binder) : Result Scope :=
  bs.foldrM (fun b ctx => ctx.push b) s


private partial def projections (ctx : Scope) (slot : Nat) (pat : Pattern)
    (next : Scope → Result Expr) : Result Expr := do
  let .bind _ fields := pat
  let depth := ctx.slots.length
  let rec visit (s : Scope) (i : Nat) : List Pattern → Result Expr
    | [] => next s
    | field :: rest => do
      let value := Expr.tupleGet (.bvar (slot + (s.slots.length - depth))) i
      let body ← projections (← s.push field.root) 0 field fun inner => visit inner (i + 1) rest
      return .let_ .top value body
  visit ctx 0 fields

private def withPatterns (ctx : Scope) (args : List Pattern) (next : Scope → Result Expr) : Result Expr := do
  let base ← ctx.frame (args.map Pattern.root)
  let rec visit (s : Scope) (i : Nat) : List Pattern → Result Expr
    | [] => next s
    | arg :: rest =>
      projections s (i + (s.slots.length - base.slots.length)) arg fun inner => visit inner (i + 1) rest
  visit base 0 args
/-
Fields of the raw-array constructor
make: return the supplied raw array
make0 through make5: construct a raw array from the supplied elements
-/
private def arrayMakers : List (PString × Expr) :=
  ("make", .lam [.top] (.bvar 0)) :: (List.range 6).map fun n =>
    (PString.ofString s!"make{n}", .lam (List.replicate n .top) (.rawArrayLit .top ((List.range n).map Expr.bvar)))

private def builtinValue (ctx : Scope) (name : String) : Option Expr := do
  if name == "raw-array" then return .record none arrayMakers
  if let some fn := effectFunction name then return fn
  if let some p := tolerance name then return .lam [.top] (comparator p (.bvar 0))
  let p ← builtin name
  let n := (δ_ty p).1.length
  return .lam (List.replicate n .top) (primitive ctx p ((List.range n).map Expr.bvar))

private def recGroup : List Surface → List (Binder × Surface) × List Surface
  | .recursive b fn :: rest =>
    let (defs, tail) := recGroup rest
    ((b, ungroup fn) :: defs, tail)
  | rest => ([], rest)

/-
Decision:
The first declaration of each name is visible throughout the recursive group until explicitly shadowed
A shadowing declaration becomes visible only after its own initializer

Consistent with Static Pyret but differs from ordinary Pyret
-/
private def groupScope (ctx : Scope) (names : List (Option String)) (access : Access)
    (position : Nat) : Scope :=
  let slots : List Slot := names.zipIdx.map fun (name, i) =>
    let earlier := (names.take i).contains name
    let later := ((names.take position).drop (i + 1)).contains name
    let visible := (!earlier || i < position) && !later
    { name := if visible then name else none, access }
  { ctx with slots := slots ++ ctx.slots }

/-
Decision:
Allocate all recursive cells before evaluating any initializer
Initialize each cell once in source order (allowing forward references but raising an error if a binding is read before initialization)

Consistent with Static Pyret.
-/
private def initializeCells (values : List Expr) (body : Expr) : Expr :=
  let writes := values.zipIdx.foldr (fun (v, i) tail => .seq (.setRef (.bvar i) v) tail) body
  values.foldr (fun _ tail => .let_ (.ref .top) (.allocUninit .top) tail) writes

private def DataDef.params (d : DataDef Surface) : List Ty := List.replicate d.arity .top

private def Scope.alias (ctx : Scope) (loc name target : String) : Result Scope := do
  let some d := ctx.dataDefs.find? (·.name == target)
    | throw s!"{loc} unsupported non-data alias {target}"
  return { ctx with dataDefs := { d with name } :: ctx.dataDefs }

/-
Datatype declaration → constructor and predicate bindings
-/
private def DataDef.bindings (d : DataDef Surface) : List (String × Expr) :=
  ("is-" ++ d.name, .lam [.top] (.isAdt d.id (.bvar 0))) ::
    d.variants.zipIdx.flatMap fun (v, i) =>
      let args := v.fields.zipIdx.map fun ((_, mutable), j) =>
        if mutable then Expr.allocRef .top (.bvar j) else .bvar j
      let ctor := if v.singleton then Expr.adtCtor d.id i d.params (some 0) []
        else .lam (List.replicate args.length .top) (.adtCtor d.id i d.params none args)
      [(v.name, ctor), ("is-" ++ v.name, .lam [.top] (.isVariant d.id i (.bvar 0)))]

private def missing (key : PString) : Expr := .primApp .raiseFieldNotFound [.lit (.str key)]

private def dispatch (ctx : Scope) (receiver fallback : Expr) (select : Nat → AdtDecl → Expr) : Expr :=
  let layouts := ctx.context.layouts.zipIdx
  let visible := if ctx.hasHooks then layouts else layouts.drop Tolerance.adts.length
  visible.foldr (fun (d, id) rest =>
    .if_ (.isAdt id receiver) (select id d) rest) fallback

/-
Receiver × field name × stored access flag → Core expression
-/
private def projectField (ctx : Scope) (receiver : Expr) (key : PString) (stored : Bool) : Expr :=
  dispatch ctx receiver (.getField receiver key) fun id d =>
    let method := if stored then none else ctx.methods.find? fun (a, k, _, _) => a == id && k == key
    if let some (_, _, idx, n) := method then
      let fn := if key == "_equals" then applyTyArgs (.gvar idx) (List.replicate (2 * d.variances.length) .top)
        else Expr.gvar idx
      .lam (List.replicate n .top) (.app fn (.bvar n :: (List.range n).map Expr.bvar))
    else
      let arms := d.variants.zipIdx.filterMap fun (v, i) => do
        let (_, pos) ← v.fields.zipIdx.find? fun ((k, _), _) => k == key
        return (i, Expr.bvar pos)
      .cases_ id (List.replicate d.variances.length .top) .top receiver arms (some (missing key))

/-
Base expression × field updates → Core expression
-/
private def extendValue (ctx : Scope) (base : Expr) (fields : List (PString × Expr)) : Expr :=
  if ctx.context.layouts.length == Tolerance.adts.length then .recExtend base fields else
    let (names, values) := fields.unzip
    let args := (List.range names.length).map fun i => Expr.bvar (i + 1)
    let body := dispatch ctx (.bvar 0) (.recExtend (.bvar 0) (names.zip args)) fun id d =>
      if names.isEmpty then .bvar 0 else
        let params := List.replicate d.variances.length Ty.top
        let arms := d.variants.zipIdx.map fun (v, i) => Id.run do
          if let some k := names.find? fun key => !(v.fields.any (·.1 == key)) then
            return (i, missing k)
          let stored := v.fields.zipIdx.map fun ((key, _), pos) =>
            match names.zipIdx.find? (·.1 == key) with
            | some (_, j) => Expr.bvar (v.fields.length + j + 1)
            | none => .bvar pos
          return (i, Expr.adtCtor id i params none stored)
        .cases_ id params .top (.bvar 0) arms none
    .app (.lam (List.replicate (fields.length + 1) .top) body) (base :: values)

/-
Decision:
Evaluate the receiver and all field values before performing any updates
Write to the existing cells in source order and return the original receiver

Consistent with Static Pyret.
-/
private def updateRecord (ctx : Scope) (base : Expr) (fields : List (PString × Expr)) : Expr :=
  if fields.isEmpty then base else
    let (names, values) := fields.unzip
    let receiver := Expr.bvar 0
    let writes := names.zipIdx.foldr (fun (name, i) rest =>
      .seq (.setRef (projectField ctx receiver name true) (.bvar (i + 1))) rest) receiver
    .app (.lam (List.replicate (fields.length + 1) .top) writes) (base :: values)

/-
Surface × lexical environment → Core expression w/out type inference

Decisions:
Check primitive arity during translation using δ_ty following Static Pyret
Raise a string when no branch matches and no fallback exists following Static Pyret
Translate left ^ right into right(left); evaluating the callee before the argument following Static Pyret
Evaluate both arguments to prim-try-catch before entering the protected computation following Static Pyret
Plain-object construction, including [obj.new-row: ...], uses make0 through make5 or make.
Actual table constructors are deferred to the table milestone.
-/
mutual
partial def translate (ctx : Scope) : Surface → Result Expr
  | .rational loc n d rough => do
    if d == 0 then throw s!"{loc} zero denominator"
    let v := mkExact n d
    if rough then roughLiteral loc (numValToFloat v) else return .lit (.num v)
  | .rough loc bits => roughLiteral loc (Float.ofBits bits)
  | .bool b => return .lit (.bool b)
  | .str s => return .lit (.str s)
  | .holeArg i => return .bvar i
  | .name loc id => do
    if let some value := ctx.lookup id then return value
    if id == "nothing" then return .lit .nothing
    if ctx.context.globals then
      if let some fn := builtinValue ctx id then return fn
    throw s!"{loc} unsupported name {id}"
  | .lambda args body => do
    return .lam (List.replicate args.length .top) (← withPatterns ctx args (translate · body))
  | .method receiver args body => do
    let body ← withPatterns ctx (args ++ [receiver]) (translate · body)
    return .methVal .top (.lam (List.replicate args.length .top) body)
  | .letrecExpr loc binds body => do
    let (defs, rest) := recGroup binds
    unless rest.isEmpty do throw s!"{loc} invalid letrec binding"
    translateGroup ctx defs .explicitLetrec (translate · body)
  | .variable_ b _ | .binding (.bind b _) _ | .recursive b _ => throw s!"{b.loc} binding outside block"
  | .assign loc name rhs => do
    let cell ← match ctx.resolve name with
      | some ({ access := .writable, .. }, i) => pure (Expr.bvar i)
      | none =>
        let some (.deref (.gvar idx)) := ctx.constants.lookup name
          | throw s!"{loc} assignment requires a mutable binding for {name}"
        unless ctx.writableGlobals.contains idx do throw s!"{loc} assignment requires a mutable binding for {name}"
        pure (.gvar idx)
      | _ => throw s!"{loc} assignment requires a mutable binding for {name}"
    return .setRef cell (← translate ctx rhs)
  | .array vs => return .rawArrayLit .top (← vs.mapM (translate ctx))
  | .construct ctor vs => do
    if let .name _ "raw-array" := ungroup ctor then
      if ctx.context.globals && (ctx.lookup "raw-array").isNone then
        return ← translate ctx (.array vs)
    let key := if vs.length ≤ 5 then s!"make{vs.length}" else "make"
    let target ← translate ctx (.field ctor key false)
    let elems ← vs.mapM (translate ctx)
    return .app target (if vs.length ≤ 5 then elems else [.rawArrayLit .top elems])
  | .object fields => return .record none (← translateMembers ctx fields)
  | .field obj key bang => do
    let base ← translate ctx obj
    let value := if ctx.context.layouts.length == Tolerance.adts.length then Expr.getField base key
      else .let_ .top base (projectField ctx (.bvar 0) key bang)
    return if bang then .deref value else value
  | .extend base fields => do
    return extendValue ctx (← translate ctx base) (← translateMembers ctx fields)
  | .update base fields => do
    return updateRecord ctx (← translate ctx base) (← translateMembers ctx fields)
  | .app loc (.group e) args => translate ctx (.app loc e args)
  | .app loc (.name _ name) args => do
    if (ctx.lookup name).isSome || name == "nothing" then
      return .app (← translate ctx (.name loc name)) (← args.mapM (translate ctx))
    if ctx.context.builtinPrims && (name == "prim-try-catch" || name == "has-field") then
      unless args.length == 2 do throw s!"{loc} wrong arity for {name}"
      if args.any (· matches .holeArg _) then throw s!"{loc} {name} requires a direct call"
      if name == "has-field" then return .primApp .hasField (← args.mapM (translate ctx))
      let fn := Expr.lam [.top, .top] (.tryCatch (.app (.bvar 0) []) (.bvar 1))
      return .app fn (← args.mapM (translate ctx))
    unless ctx.context.globals do throw s!"{loc} unsupported call {name} in empty-context"
    if let some fn@(.lam params _) := effectFunction name then
      unless args.length == params.length do throw s!"{loc} wrong arity for {name}"
      return .app fn (← args.mapM (translate ctx))
    if let some p := tolerance name then
      let [arg] := args | throw s!"{loc} wrong arity for {name}"
      return comparator p (← translate ctx arg)
    let some p := builtin name | throw s!"{loc} unsupported call {name}"
    unless args.length == (δ_ty p).1.length do throw s!"{loc} wrong arity for {name}"
    return primitive ctx p (← args.mapM (translate ctx))
  | .app _ fn args => return .app (← translate ctx fn) (← args.mapM (translate ctx))
  | .group e | .userBlock e => translate ctx e
  | .binary loc op left right => do
    for child in [left, right] do
      if let .binary _ inner .. := child then
        unless inner == op do throw s!"{loc} mixed-binops (use parentheses)"
    if op == "op^" then return ← translate ctx (.app loc right [left])
    binary ctx loc op (← translate ctx left) (← translate ctx right)
  | .block loc [] => throw s!"{loc} empty block"
  | .block _ stmts => translateBlock ctx stmts
  | .tuple fields => return .tuple none (← fields.mapM (translate ctx))
  | .project tup idx => return .tupleGet (← translate ctx tup) idx
  | .when_ test body => do
    let unit := Expr.lit .nothing
    return .if_ (← translate ctx test) (.seq (← translate ctx body) unit) unit
  | .branches kind arms fallback => do
    let pairs ← arms.mapM fun (t, b) => do return (← translate ctx t, ← translate ctx b)
    let otherwise ← match fallback with
      | some e => translate ctx e
      | none => pure (.raise (.lit (.str (kind ++ ": no matching branch"))))
    return pairs.foldr (fun (t, b) rest => .if_ t b rest) otherwise
  | .alias loc .. => throw s!"{loc} alias outside block"
  | .dataDef d => throw s!"{d.loc} data outside block"
  | .casesExpr loc name value arms fallback => do
    let some d := ctx.dataDefs.find? (·.name == name) | throw s!"{loc} unknown data {name}"
    let scrut ← translate ctx value
    let inner ← ctx.push ⟨loc, none, false⟩
    let branches ← arms.mapM fun arm => do
      let some (v, i) := d.variants.zipIdx.find? (·.1.name == arm.name)
        | throw s!"{loc} unknown variant {arm.name}"
      unless v.singleton == arm.singleton && v.fields.map Prod.snd == arm.args.map Prod.snd do
        throw s!"{loc} invalid pattern for {arm.name}"
      let raw ← inner.frame (List.replicate arm.args.length ⟨loc, none, false⟩)
      let body ← withPatterns raw (arm.args.map Prod.fst) (translate · arm.body)
      let args := arm.args.zipIdx.map fun ((_, ref), j) =>
        if ref then Expr.deref (.bvar j) else .bvar j
      return (i, Expr.app (.lam (List.replicate args.length .top) body) args)
    unless (branches.map Prod.fst).eraseDups.length == branches.length do
      throw s!"{loc} duplicate cases arm"
    if fallback.isNone && branches.length != d.variants.length then throw s!"{loc} non-exhaustive cases"
    let other ← fallback.mapM (translate inner)
    return .let_ .top scrut (.if_ (.isAdt d.id (.bvar 0))
      (.cases_ d.id d.params .top (.bvar 0) branches other) (.raise (.lit (.str "cases: wrong data"))))
  | .unsupported loc tag => throw s!"{loc} unsupported {tag}"

private partial def translateMembers (ctx : Scope) (fields : List (Member Surface)) :
    Result (List (PString × Expr)) :=
  fields.mapM fun field => do
    let value ← translate ctx field.value
    return (field.name, if field.isMutable then .allocRef .top value else value)

/-
Lexical environment × recursive bindings × group kind × continuation → Core expression

Decisions:
Use Core letrec when all bindings are lambdas
Otherwise use internal cells to support recursive value initialization
Premature reads in both rec and explicit letrec report uninitialized following Static Pyret
-/
private partial def translateGroup (ctx : Scope) (defs : List (Binder × Surface))
    (kind : GroupKind) (next : Scope → Result Expr) : Result Expr := do
  let explicitLetrec := kind == .explicitLetrec
  let names := defs.map fun (b, _) => b.name
  let mut checked := ctx
  for ((b, _), i) in defs.zipIdx do
    if explicitLetrec && b.name.isSome && (names.take i).contains b.name then
      throw s!"{b.loc} duplicate letrec binding"
    checked ← checked.push b
  let functions := defs.all fun (_, rhs) => rhs matches .lambda ..
  let scopeAt := groupScope ctx names (if functions then .direct else .forward)
  if functions then
    let entries ← defs.zipIdx.mapM fun ((b, rhs), i) => do
      let .lambda args body := rhs | throw s!"{b.loc} expected function"
      let sig : RecSig := ([], List.replicate args.length .top, .top)
      return (sig, ← withPatterns (scopeAt i) args (translate · body))
    let (sigs, bodies) := entries.unzip
    return .letrec sigs bodies (← next (scopeAt defs.length))
  let values ← defs.zipIdx.mapM fun ((_, rhs), i) => translate (scopeAt i) rhs
  return initializeCells values (← next (scopeAt defs.length))

/-
Lexical environment × list of Surface statements → Core expression

Decisions:
Group consecutive recursive declarations together
Translate both mutable and immutable non-recursive initializers before introducing their bindings following Static Pyret
-/
private partial def translateBlock (ctx : Scope) : List Surface → Result Expr
  | [] => return .lit .nothing
  | .alias loc name target :: rest => do translateBlock (← ctx.alias loc name target) rest
  | .dataDef d :: rest => do
    unless d.shared.isEmpty && d.variants.all (·.methods.isEmpty) do
      throw s!"{d.loc} unsupported local data methods"
    translateBlock { ctx with dataDefs := d :: ctx.dataDefs, constants := d.bindings ++ ctx.constants } rest
  | .variable_ b value :: rest => do
    unless b.name.isSome do throw s!"{b.loc} expected named variable"
    let init ← translate ctx value
    let body ← translateBlock (← ctx.push b .writable) rest
    return .let_ (.ref .top) (.allocRef .top init) body
  | .binding b value :: rest => do
    let init ← translate ctx value
    return .let_ .top init (← withPatterns ctx [b] (translateBlock · rest))
  | stmts@(.recursive .. :: _) => do
    let (defs, rest) := recGroup stmts
    translateGroup ctx defs .declarations (translateBlock · rest)
  | [last] => translate ctx last
  | first :: rest => return .seq (← translate ctx first) (← translateBlock ctx rest)
end

private def DataDef.methodNames (d : DataDef Surface) : List PString :=
  ((d.shared ++ d.variants.flatMap (·.methods)).map Prod.fst).eraseDups

/-
Scope × datatype declaration × method name × arity → Core method implementation
-/
private def translateMethod (ctx : Scope) (d : DataDef Surface) (key : PString) (n : Nat) :
    Result Expr := do
  let mut branches := []
  for (v, i) in d.variants.zipIdx do
    let some impl := v.methods.lookup key <|> d.shared.lookup key | continue
    let .method self args body := impl | throw s!"{d.loc} invalid method"
    unless args.length == n do throw s!"{d.loc} inconsistent method arity"
    let params := self :: args
    let rhs ← withPatterns ctx params (translate · body)
    branches := (i, rename ctx.context.layouts (· + v.fields.length) rhs) :: branches
  let body := Expr.cases_ d.id d.params .top (.bvar 0) branches (some (missing key))
  let fn := Expr.lam (List.replicate (n + 1) .top) body
  if key == "_equals" then
    unless n == 3 do throw s!"{d.loc} invalid _equals arity"
    return (List.range (2 * d.arity)).foldr (fun _ e => .tyLam e) fn
  return fn

/-
Source statements → reordered source statements
-/
private def orderDeclarations : List Surface → List Surface
  | [] => []
  | stmt :: rest =>
    let tail := orderDeclarations rest
    if stmt matches .recursive .. then
      let early := tail.takeWhile fun e => e matches .dataDef .. | .alias ..
      let moved := early.map fun e => match e with
        | .dataDef d => Surface.dataDef { d with precedingRec := d.precedingRec + 1 }
        | other => other
      moved ++ stmt :: tail.drop early.length
    else stmt :: tail

private def dataGroup : List Surface → List (DataDef Surface) × List Surface × List Surface
  | .dataDef d :: rest =>
    let (ds, aliases, tail) := dataGroup rest
    (d :: ds, aliases, tail)
  | a@(.alias ..) :: rest =>
    let (ds, aliases, tail) := dataGroup rest
    (ds, a :: aliases, tail)
  | rest => ([], [], rest)

private partial def bindGlobal (ctx : Scope) (pat : Pattern) (value : Expr) : Result Scope := do
  let .bind b fields := pat
  let _ ← ctx.push b
  let mut scope := ctx
  if let some name := b.name then
    scope := { scope with constants := (name, value) :: scope.constants }
  for (field, i) in fields.zipIdx do
    scope ← bindGlobal scope field (.tupleGet value i)
  return scope

private def globalScope (ctx : Scope) (names : List (Option String)) (values : List Expr)
    (position : Nat) : Scope :=
  let frame := groupScope ctx names .direct position
  let bindings := (frame.slots.zip values).filterMap fun (slot, value) =>
    slot.name.map (·, value)
  { ctx with constants := bindings ++ ctx.constants }

structure Translation where
  layouts : Adts
  decls : List TopDecl
  body : Expr

/-
Scope × next global index × accumulated Core declarations × remaining source statements → Translation
-/
private partial def translateTop (ctx : Scope) (index : Nat) (decls : List TopDecl)
    (stmts : List Surface) : Result Translation := do
  unless stmts.any (fun e => match e with
    | .dataDef d => !d.methodNames.isEmpty
    | _ => false) do
    return ⟨ctx.context.layouts, decls, ← translateBlock ctx stmts⟩
  match stmts with
  | .alias loc name target :: rest => translateTop (← ctx.alias loc name target) index decls rest
  | .dataDef _ :: _ | .recursive .. :: _ =>
    let (ds, aliases, tail) := dataGroup stmts
    let (group, rest) := recGroup tail
    let mut scope := { ctx with dataDefs := ds ++ ctx.dataDefs,
                                constants := ds.flatMap DataDef.bindings ++ ctx.constants }
    for a in aliases do
      if let .alias loc name target := a then scope ← scope.alias loc name target
    let mut specs := []
    let mut layouts := ctx.context.layouts
    for d in ds do
      for key in d.methodNames do
        let some (.method _ args _) := (d.shared ++ d.variants.flatMap (·.methods)).lookup key
          | throw s!"{d.loc} invalid method"
        let idx := index + specs.length
        specs := specs ++ [(d, key, args.length)]
        scope := { scope with methods := (d.id, key, idx, args.length) :: scope.methods }
        if key == "_equals" then
          layouts := layouts.modify d.id fun layout => { layout with equalsHook := some ⟨idx, 1, 2⟩ }
    scope := { scope with context := { scope.context with layouts } }
    let names := group.map (·.1.name)
    let functions := group.all (·.2 matches .lambda ..)
    let refs := group.zipIdx.map fun (_, i) =>
      let cell := Expr.gvar (index + specs.length + i)
      if functions then cell else .deref cell
    let scopeAt := globalScope scope names refs
    let full := scopeAt group.length
    let methods ← specs.mapM fun (d, key, n) => do
      return DefEntry.mk .top (← translateMethod (scopeAt d.precedingRec) d key n)
    let values ← group.zipIdx.mapM fun ((_, rhs), i) => translate (scopeAt i) rhs
    let next := index + methods.length + values.length
    if functions then
      let defs := methods ++ values.map (DefEntry.mk .top)
      translateTop full next (decls ++ [.funGroup defs]) rest
    else
      let cells := List.replicate group.length (TopDecl.valDecl (.ref .top) (.allocUninit .top))
      let writes := values.zipIdx.foldr (fun (v, i) body =>
        Expr.seq (.setRef (.gvar (index + methods.length + i)) v) body) (.lit .nothing)
      let prefixDecls := decls ++ [.funGroup methods] ++ cells ++ [.valDecl .top writes]
      translateTop full (next + 1) prefixDecls rest
  | .binding pat e :: rest =>
    let init ← translate ctx e
    let scope ← bindGlobal ctx pat (.gvar index)
    translateTop scope (index + 1) (decls ++ [.valDecl .top init]) rest
  | first :: rest =>
    let (binder, init, value) ← match first with
      | .variable_ b e => pure (some b, Expr.allocRef .top (← translate ctx e), Expr.deref (.gvar index))
      | _ => pure (none, ← translate ctx first, Expr.gvar index)
    let mut scope := ctx
    if let some b := binder then
      let _ ← ctx.push b
      if let some name := b.name then
        scope := { ctx with constants := (name, value) :: ctx.constants,
                            writableGlobals := index :: ctx.writableGlobals }
    translateTop scope (index + 1) (decls ++ [.valDecl .top init]) rest
  | [] => return ⟨ctx.context.layouts, decls, .lit .nothing⟩

/-
Source context × Surface → Core expression

Decision:
An empty program evaluates to nothing and an empty nested block is invalid
-/
def translateProgram (ctx : SourceContext) : Surface → Result Translation
  | .block _ stmts => do
    let plain := stmts.filterMap fun e => match e with
      | .dataDef d => if d.methodNames.isEmpty && d.arity == 0 then some d else none
      | _ => none
    let hasHooks := stmts.any fun e => match e with
      | .dataDef d => d.methodNames.contains "_equals"
      | _ => false
    let scope : Scope := { context := ctx, dataDefs := plain, forwardData := plain.flatMap DataDef.bindings, hasHooks }
    translateTop scope 0 [] (orderDeclarations stmts)
  | body => return ⟨ctx.layouts, [], ← translate { context := ctx } body⟩

def demoFuel : Nat := 10000

/-
Dependency modules × leaf module → IO UInt32

Decision:
Explicitly reject a missing main since evalDAG would silently return nothing
-/
def evaluate (modules : List ModuleUnit) (leaf : ModuleUnit) : IO UInt32 := do
  let some (body, _) := leaf.main | IO.eprintln "missing main"; return 1
  IO.println s!"dependencies={modules.length} leaf={leaf.name.toAsciiString?.getD "<non-ASCII>"} main={reprStr body}"
  match evalDAG demoFuel modules leaf with
  | .val store value =>
    IO.println s!"value={reprStr value} store={reprStr store}"
    return 0
  | .dynErr err => IO.eprintln s!"runtime error: {reprStr err}"
  | .stuck => IO.eprintln "stuck"
  | .outOfFuel => IO.eprintln "out of fuel"
  return 1

/-
JSON packet from stdin → IO UInt32

Workflow:
Pyret source
→ Static Pyret parser + well-formedness check (run.cjs)
→ Erase supported type annotations and explicit type applications during encoding
→ JSON packet
→ Json.parse
→ decode (starting w/ Tolerance.adts)
→ SourceContext × Surface
→ translateProgram
→ Translation (datatype layouts + global declarations + Core main)
→ ModuleUnit
→ evaluate (evalDAG)
→ Evaluation result + exit code
-/
def main : IO UInt32 := do
  let input ← (← IO.getStdin).readToEnd
  match Json.parse input >>= decode Tolerance.adts with
  | .error message => IO.eprintln s!"bridge: {message}"; return 1
  | .ok (ctx, surface) =>
    match translateProgram ctx surface with
    | .error message => IO.eprintln s!"translation: {message}"; return 1
    | .ok result =>
      evaluate [] { name := "interactions", baseAdts := 0, baseDefs := 0,
                    adts := result.layouts, decls := result.decls, main := some (result.body, .top) }
