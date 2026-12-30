import OmpKit

/-!
R3-FABLE-06 prototype: the Lean model as an executable oracle.

Reads one JSON object per line on stdin, `{"family": ..., "input": ...}`, and writes one line per
input, `{"family": ..., "input": ..., "expected": ...}`, computed by the same definitions the
registered theorems name. The G3L job pipes seeded fast-check samples through this program, so a
generated input is judged by the model, not by a TypeScript copy of it. Unknown families and
malformed inputs fail the run: no row is skipped.
-/

open Lean OmpKit

private def fail {α : Type} (line : String) (reason : String) : IO α :=
  throw <| IO.userError s!"oracle: {reason}: {line}"

private def decode {α : Type} [FromJson α] (line : String) (j : Json) : IO α :=
  match fromJson? j with
  | .ok v => pure v
  | .error e => fail line e

private def field {α : Type} [FromJson α] (line : String) (j : Json) (name : String) : IO α :=
  match j.getObjValAs? α name with
  | .ok v => pure v
  | .error e => fail line e

private def decide (line : String) : IO Json := do
  let json ← match Json.parse line with
    | .ok j => pure j
    | .error e => fail line e
  let family ← match json.getObjValAs? String "family" with
    | .ok f => pure f
    | .error e => fail line e
  let input ← match json.getObjVal? "input" with
    | .ok i => pure i
    | .error e => fail line e
  let expected ← match family with
    | "stock-guidance" =>
      match fromJson? (α := Array Bool) input with
      | .ok #[a, e, t] => pure (toJson (stockGuidance a e t))
      | _ => fail line "stock-guidance wants [active, excluded, trusted]"
    | "admission" => do pure (caseLabel (admit (← decode line input)))
    | "reanchor" => do pure (caseLabel (reanchor (← decode line input)))
    | "lesson-trust" => do
      let id ← field line input "id"
      let provenance ← field line input "provenance"
      pure (toJson (guidance id provenance))
    | "survey" => do pure (toJson (operationalRows (← decode line input)))
    | "currency" => do
      let rows : Array (List Edge) ← decode line input
      if rows.any List.isEmpty then fail line "currency occurrences must be nonempty per key"
      pure (toJson ((normalizedCurrency rows).map reprStr))
    | "successor" => do pure (toJson (successor (← decode line input)))
    | other => fail line s!"unknown family {other}"
  return Json.mkObj [("family", toJson family), ("input", input), ("expected", expected)]

partial def loop (stdin stdout : IO.FS.Stream) (count : Nat) : IO Nat := do
  let line ← stdin.getLine
  if line.isEmpty then return count
  if line.toList.all Char.isWhitespace then loop stdin stdout count
  else
    stdout.putStrLn (← decide line).compress
    loop stdin stdout (count + 1)

def main : IO UInt32 := do
  let count ← loop (← IO.getStdin) (← IO.getStdout) 0
  if count == 0 then
    IO.eprintln "oracle: no inputs"
    return 1
  return 0
