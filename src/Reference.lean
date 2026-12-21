import Lean.Data.Json
import StaticPyret.Modules

open Lean (Json)
open StaticPyret

/-
Representation of Pyret source syntax in Lean based on the parser's AST (ast.ts)
Preserves source constructs + defers semantic decisions (e.g. + → numAdd) to translation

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

/-Plain strings used for errors-/
abbrev Result := Except String

/-
JSON AST node → Surface

Decision:
Preserve unsupported constructs so translation can reject them separately from decoding errors (see the fallback case)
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
  | "s-id" => return .name loc (← j.getObjValAs? String "name")
  | "s-app" => return .app loc (← child "callee") (← children "args")
  | "s-op" => return .binary loc (← j.getObjValAs? String "op") (← child "left") (← child "right")
  | "s-paren" => return .group (← child "expr")
  | "s-user-block" => return .userBlock (← child "body")
  | "s-block" => return .block loc (← children "stmts")
  | "s-tuple" => return .tuple (← children "fields")
  | "s-tuple-get" => return .project (← child "tup") (← j.getObjValAs? Nat "index")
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
Reuse Core's primitive name mapping with explicit aliases + an
allowlist (subset of GLOBAL_BUILTINS).

Temporary:
Resolve builtins by name alone
Remains as such until I implement lexical scope and shadowing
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
Surface → Core expression w/out type inference

Decisions:
Check primitive arity during translation using δ_ty following Static Pyret
Raise a string when no branch matches and no fallback exists following Static Pyret
-/
partial def translate (ctx : SourceContext) : Surface → Result Expr
  | .rational loc n d rough => do
    if d == 0 then throw s!"{loc} zero denominator"
    let v := mkExact n d
    if rough then roughLiteral loc (numValToFloat v) else return .lit (.num v)
  | .rough loc bits => roughLiteral loc (Float.ofBits bits)
  | .bool b => return .lit (.bool b)
  | .str s => return .lit (.str s)
  | .name _ "nothing" => return .lit .nothing
  | .name loc id => throw s!"{loc} unsupported name {id}"
  | .app loc (.group e) args => translate ctx (.app loc e args)
  | .app loc (.name _ name) args => do
    if let .empty := ctx then throw s!"{loc} unsupported call {name} in empty-context"
    let some p := builtin name | throw s!"{loc} unsupported call {name}"
    unless args.length == (δ_ty p).1.length do throw s!"{loc} wrong arity for {name}"
    return .primApp p (← args.mapM (translate ctx))
  | .app loc _ _ => throw s!"{loc} unsupported call target"
  | .group e | .userBlock e => translate ctx e
  | .binary loc op left right => do
    for child in [left, right] do
      if let .binary _ inner .. := child then
        unless inner == op do throw s!"{loc} mixed-binops (use parentheses)"
    if op == "op^" then throw s!"{loc} unsupported pipeline call ^"
    binary loc op (← translate ctx left) (← translate ctx right)
  | .block loc stmts => do
    let last :: earlier := (← stmts.mapM (translate ctx)).reverse | throw s!"{loc} empty block"
    return earlier.foldl (fun tail first => .seq first tail) last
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

def translateProgram (ctx : SourceContext) : Surface → Result Expr
  | .block _ [] => return .lit .nothing
  | body => translate ctx body

def demoFuel : Nat := 10000

/-
Evaluate using Static Pyret's existing Core evaluator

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
Workflow:
Pyret source
→ Static Pyret parser + well-formedness check (run.cjs)
→ JSON packet
→ Json.parse
→ decode (decodeNode)
→ SourceContext × Surface
→ translateProgram (translate + builtin + binary + roughLiteral)
→ Core Expr
→ ModuleUnit
→ evaluate (evalDAG)
→ Evaluation result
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
