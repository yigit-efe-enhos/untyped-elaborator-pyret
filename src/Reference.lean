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
Representation of Pyret source syntax in Lean based on the parser's AST (ast.ts)
Preserves source constructs where possible and defers Core-specific decisions (e.g. + → numAdd) to translation

Decisions:
Exact numbers → numerator and denominator (integers have denominator 1)
Rough literals → IEEE 754 binary64 bits
Rough fractions → numerator and denominator with rough = true

Parentheses → preserved until the mixed-operator check
-/
inductive Surface where
  | rational (loc : String) (num : Int) (den : Nat) (rough : Bool)
  | rough (loc : String) (bits : UInt64)
  | bool (value : Bool)
  | str (value : String)
  | name (loc id : String)
  | holeArg (index : Nat)
  | binding (binder : Pattern) (value : Surface) (statement : Bool)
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
Defer evaluation of all other operands (including the callee) until the generated function is called (consistent with both Pyret and Static Pyret)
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

/-
JSON AST node → Surface

Decision:
Preserve the tag and location of unsupported constructs so translation can reject them separately from decoding errors (see the fallback case)
-/
private partial def decodeNode (j : Json) : Result Surface := do
  let field := j.getObjVal?
  let tag ← j.getObjValAs? String "tag"
  let loc ← j.getObjValAs? String "loc"
  let child := fun key => do decodeNode (← field key)
  let children := fun key => do (← j.getObjValAs? (List Json) key).mapM decodeNode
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
    let units ← j.getObjValAs? (Array Nat) "units"
    if units.any (· > 0xFFFF) then throw s!"{loc} invalid UTF-16 unit"
    return .str (fromUtf16Units (units.map Nat.toUInt16))
  | "s-bool" => return .bool (← j.getObjValAs? Bool "value")
  | "s-let" | "s-let-bind" => return .binding (← decodePattern (← field "binder")) (← child "value") (tag == "s-let")
  | "s-rec" | "s-letrec-bind" => return .recursive (← decodeBinder (← field "binder")) (← child "value")
  | "s-letrec" => return .letrecExpr loc (← children "binds") (← child "body")
  | "s-let-expr" => return .block loc ((← children "binds") ++ [← child "body"])
  | "s-id" => return .name loc (← j.getObjValAs? String "name")
  | "s-lam" | "s-fun" =>
    let args ← (← j.getObjValAs? (List Json) "args").mapM decodePattern
    let fn := Surface.lambda args (← child "body")
    if tag == "s-fun" then return .recursive ⟨loc, some (← j.getObjValAs? String "name"), false⟩ fn
    return fn
  | "s-app" =>
    return sectionExpr loc ((← child "callee") :: (← children "args")) fun parts =>
      .app loc parts.head! parts.tail
  | "s-op" =>
    let op ← j.getObjValAs? String "op"
    return sectionExpr loc [← child "left", ← child "right"] fun parts =>
      .binary loc op parts[0]! parts[1]!
  | "s-paren" => return .group (← child "expr")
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

inductive SourceContext where
  | global | empty

/-
JSON packet → SourceContext × Surface

Temporary:
Validate the two closed contexts and pass the context and program body to translation
Remains as such until I implement modules/imports/preludes support
-/
def decode (packet : Json) : Result (SourceContext × Surface) := do
  let _ ← packet.getObjValAs? String "source"
  unless (← packet.getObjValAs? String "uri") == "interactions" do throw "invalid context"
  let program ← packet.getObjVal? "program"
  unless (← program.getObjValAs? String "tag") == "s-program" do throw "expected s-program"
  let noPrelude ← packet.getObjValAs? Bool "noPrelude"
  let ctx ← match ← program.getObjValAs? (Option String) "context" with
    | some "empty-context" => pure SourceContext.empty
    | none => if noPrelude then pure SourceContext.global else throw "invalid context"
    | _ => throw "invalid context"
  let block ← decodeNode (← program.getObjVal? "block")
  unless block matches .block .. do throw "expected s-block"
  return (ctx, block)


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
Binary operator + translated operands → Core expression

Decisions:
Arithmetic and ordering → numeric primitives following current Static Pyret behavior
Equality → generic primitives to remain independent of type inference
=~ → equalNow following Static Pyret and Pyret
-/
private def binary (loc op : String) (a b : Expr) : Result Expr := do
  let strict := fun p => Expr.primApp p [a, b]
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
Float → Core rough number literal
-/
private def roughLiteral (loc : String) (f : Float) : Result Expr := do
  if f.isNaN || f.isInf then throw s!"{loc} nonfinite rough literal"
  return .lit (.num (.rough f.toBits))

/-
Determine how a binding's value is accessed
direct:  read the value directly
forward: dereference an internal cell
checked: dereference an internal cell and convert uninitialized reads into userRaise
-/
inductive Access where
  | direct | forward | checked

structure Slot where
  name : Option String
  access : Access
  -- An implicit self-reference is readable during initialization, but
  -- does not count as a prior declaration until the initializer ends.
  pending : Bool := false

inductive GroupKind where
  | implicitSelf | declarations | explicitLetrec
  deriving BEq

/-
Represent the lexical environment during translation
context: determines available global bindings
slots: ordered list (w.r.t Core de Bruijn indices) of binding names and their access mechanisms

Notably anonymous bindings still occupy a slot
-/
structure Scope where
  context : SourceContext
  slots : List Slot := []

private def Scope.lookup (s : Scope) (name : String) : Option Expr := do
  let (slot, i) ← s.slots.zipIdx.find? fun (slot, _) => slot.name == some name
  match slot.access with
  | .direct => return .bvar i
  | .forward => return .deref (.bvar i)
  | .checked =>
    return .tryCatch (.deref (.bvar i)) (.lam [.str, .top] (.raise (.bvar 1)))

private def tolerance (name : String) : Option Prim := do
  guard (["within", "within-now", "within-abs", "within-abs-now", "within-rel",
    "within-rel-now", "num-within", "num-within-abs", "num-within-rel"].contains name)
  Prim.fromWireName? (name ++ "3")

/-
Validate the tolerance once when constructing the comparator
Catches invalid tolerances even if the comparator is never called  (consistent with Static Pyret)
-/
private def comparator (p : Prim) (tol : Expr) : Expr :=
  .let_ .top (.primApp .checkNonNegTol [tol])
    (.lam [.top, .top] (.primApp p [.bvar 2, .bvar 0, .bvar 1]))

private def Scope.bound (s : Scope) (name : String) (includePending := true) : Bool :=
  s.slots.any (fun slot => slot.name == some name && (includePending || !slot.pending)) ||
  match s.context with
  | .empty => false
  | .global => name == "nothing" || (builtin name).isSome || (tolerance name).isSome ||
    ["raise", "print", "display", "print-error", "display-error", "time-now",
     "ref-get", "ref-set", "raw-array", "raw-array-of", "raw-array-get", "raw-array-set",
     "raw-array-length"].contains name

private def Scope.push (s : Scope) (b : Binder) : Result Scope := do
  if let some name := b.name then
    if !b.shadows && s.bound name (includePending := false) then throw s!"{b.loc} shadowing {name} requires shadow"
  return { s with slots := { name := b.name, access := .direct } :: s.slots }

/-
SubstList consumes arguments (and recursive closures) in source order
Consistent with Core's substitution order
-/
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

private def builtinValue (name : String) : Option Expr := do
  if let some p := tolerance name then return .lam [.top] (comparator p (.bvar 0))
  let p ← builtin name
  let n := (δ_ty p).1.length
  return .lam (List.replicate n .top) (.primApp p ((List.range n).map Expr.bvar))

private def recGroup : List Surface → List (Binder × Surface) × List Surface
  | .recursive b fn :: rest =>
    let (defs, tail) := recGroup rest
    ((b, ungroup fn) :: defs, tail)
  | rest => ([], rest)

private partial def Pattern.binds (name : String) : Pattern → Bool
  | .bind b fields => b.name == some name || fields.any (Pattern.binds name)

private partial def freeIn (name : String) : Surface → Bool
  | .name _ id => name == id
  | .group e | .userBlock e | .project e _ | .binding _ e _ => freeIn name e
  | .lambda args body => !args.any (Pattern.binds name) && freeIn name body
  | .app _ fn args => freeIn name fn || args.any (freeIn name)
  | .binary _ _ l r | .when_ l r => freeIn name l || freeIn name r
  | .tuple fields => fields.any (freeIn name)
  | .branches _ arms fallback =>
    arms.any (fun (t, b) => freeIn name t || freeIn name b) || fallback.any (freeIn name)
  | .letrecExpr loc defs body => freeIn name (.block loc (defs ++ [body]))
  | .block loc (.binding pat rhs _ :: rest) =>
    freeIn name rhs || (!pat.binds name && freeIn name (.block loc rest))
  | .block loc stmts@(.recursive .. :: _) =>
    let (defs, rest) := recGroup stmts
    !(defs.any fun (b, _) => b.name == some name) &&
      (defs.any (fun (_, rhs) => freeIn name rhs) || freeIn name (.block loc rest))
  | .block loc (first :: rest) => freeIn name first || freeIn name (.block loc rest)
  | _ => false

/-
Decision:
The first declaration of each name is visible throughout the recursive group until explicitly shadowed
A shadowing declaration becomes visible only after its own initializer

Consistent with Static Pyret but differs from ordinary Pyret
-/
private def groupScope (ctx : Scope) (names : List (Option String)) (access : Access)
    (kind : GroupKind) (position : Nat) : Scope :=
  let pending := kind == .implicitSelf && position == 0
  let slots : List Slot := names.zipIdx.map fun (name, i) =>
    let earlier := (names.take i).contains name
    let later := ((names.take position).drop (i + 1)).contains name
    let visible := (!earlier || i < position) && !later
    { name := if visible then name else none, access, pending }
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

/-
Surface × lexical environment → Core expression w/out type inference

Decisions:
Check primitive arity during translation using δ_ty following Static Pyret
Raise a string when no branch matches and no fallback exists following Static Pyret
Translate left ^ right into right(left); evaluating the callee before the argument following Static Pyret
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
    if let .global := ctx.context then
      if let some fn := builtinValue id then return fn
    throw s!"{loc} unsupported name {id}"
  | .lambda args body => do
    return .lam (List.replicate args.length .top) (← withPatterns ctx args (translate · body))
  | .letrecExpr loc binds body => do
    let (defs, rest) := recGroup binds
    unless rest.isEmpty do throw s!"{loc} invalid letrec binding"
    translateGroup ctx defs .explicitLetrec (translate · body)
  | .binding (.bind b _) _ _ | .recursive b _ => throw s!"{b.loc} binding outside block"
  | .app loc (.group e) args => translate ctx (.app loc e args)
  | .app loc (.name _ name) args => do
    if (ctx.lookup name).isSome || name == "nothing" then
      return .app (← translate ctx (.name loc name)) (← args.mapM (translate ctx))
    if let .empty := ctx.context then throw s!"{loc} unsupported call {name} in empty-context"
    if let some p := tolerance name then
      let [arg] := args | throw s!"{loc} wrong arity for {name}"
      return comparator p (← translate ctx arg)
    let some p := builtin name | throw s!"{loc} unsupported call {name}"
    unless args.length == (δ_ty p).1.length do throw s!"{loc} wrong arity for {name}"
    return .primApp p (← args.mapM (translate ctx))
  | .app _ fn args => return .app (← translate ctx fn) (← args.mapM (translate ctx))
  | .group e | .userBlock e => translate ctx e
  | .binary loc op left right => do
    for child in [left, right] do
      if let .binary _ inner .. := child then
        unless inner == op do throw s!"{loc} mixed-binops (use parentheses)"
    if op == "op^" then return ← translate ctx (.app loc right [left])
    binary loc op (← translate ctx left) (← translate ctx right)
  | .block loc [] => throw s!"{loc} empty block"
  | .block _ stmts => translateBlock false ctx stmts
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
  | .unsupported loc tag => throw s!"{loc} unsupported {tag}"

/-
Lexical environment × recursive bindings × group kind × continuation → Core expression

Decisions:
Use Core letrec when all bindings are lambdas
Otherwise use internal cells to support recursive value initialization
Following Static Pyret distinguish early reads in rec (uninitialized) from those in explicit letrec (userRaise)

Temporary:
Explicit letrec with non-function bindings is unsupported in empty-context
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
  if explicitLetrec && !functions then
    if let .empty := ctx.context then throw "value letrec unsupported in empty-context"
  let access := if functions then Access.direct else if explicitLetrec then .checked else .forward
  let scopeAt := groupScope ctx names access kind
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
Top-level flag × lexical environment × list of Surface statements → Core expression

Decisions:
Group consecutive recursive declarations together
A non-recursive binding ends the recursive group

Allow implicit self-reference in ordinary local bindings when the name
is not already bound BUT not in top-level or explicit let bindings
-/
private partial def translateBlock (topLevel : Bool) (ctx : Scope) : List Surface → Result Expr
  | [] => return .lit .nothing
  | .binding b value statement :: rest => do
    if let .bind binder [] := b then
      if let some name := binder.name then
        if statement && !topLevel && !binder.shadows && !ctx.bound name && freeIn name value then
          return ← translateGroup ctx [(binder, value)] .implicitSelf (translateBlock topLevel · rest)
    let init ← translate ctx value
    return .let_ .top init (← withPatterns ctx [b] (translateBlock topLevel · rest))
  | stmts@(.recursive .. :: _) => do
    let (defs, rest) := recGroup stmts
    translateGroup ctx defs .declarations (translateBlock topLevel · rest)
  | [last] => translate ctx last
  | first :: rest => return .seq (← translate ctx first) (← translateBlock topLevel ctx rest)
end

def translateProgram (ctx : SourceContext) : Surface → Result Expr
  | .block _ stmts => translateBlock true { context := ctx } stmts
  | body => translate { context := ctx } body

def demoFuel : Nat := 10000

/-
Dependency modules × leaf module → IO UInt32

Decision:
Explicitly reject a missing main since evalDAG would silently return nothing
-/
def evaluate (modules : List ModuleUnit) (leaf : ModuleUnit) : IO UInt32 := do
  let some (body, _) := leaf.main | IO.eprintln "missing main"; return 1
  IO.println s!"dependencies={modules.length} leaf={leaf.name} main={reprStr body}"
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
→ JSON packet
→ Json.parse
→ decode
→ SourceContext × Surface
→ translateProgram
→ Core Expr
→ ModuleUnit
→ evaluate (evalDAG)
→ Evaluation result + exit code
-/
def main : IO UInt32 := do
  let input ← (← IO.getStdin).readToEnd
  match Json.parse input >>= decode with
  | .error message => IO.eprintln s!"bridge: {message}"; return 1
  | .ok (ctx, surface) =>
    match translateProgram ctx surface with
    | .error message => IO.eprintln s!"translation: {message}"; return 1
    | .ok body =>
      evaluate [] { name := "interactions", baseAdts := 0, baseDefs := 0,
                    adts := [], decls := [], main := some (body, .top) }
