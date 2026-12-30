import Lean

open Lean
namespace OmpKit.OracleSupport

structure Input (α : Type) where
  family : String
  input : α
  deriving FromJson

private def row (family : String) (input expected : Json) : Json :=
  Json.mkObj [("family", toJson family), ("input", input), ("expected", expected)]

partial def replay [FromJson α] [ToJson β] (family : String) (decideRow : α → β)
    (stdin stdout : IO.FS.Stream) (count : Nat) : IO UInt32 := do
  let line ← stdin.getLine
  if line.isEmpty then
    if count == 0 then
      IO.eprintln s!"oracle: no inputs for {family}"
      return 1
    return 0
  match Json.parse line with
  | .ok json =>
    match fromJson? (α := Input α) json, json.getObjVal? "input" with
    | .ok request, .ok exact =>
      if request.family != family then
        throw (IO.userError s!"oracle: expected family {family}, got {request.family}")
      stdout.putStrLn (row family exact (toJson (decideRow request.input))).compress
      replay family decideRow stdin stdout (count + 1)
    | .error why, _ | _, .error why => throw (IO.userError s!"oracle: malformed {family} row {count}: {why}")
  | .error why => throw (IO.userError s!"oracle: malformed {family} row {count}: {why}")

def run [FromJson α] [ToJson α] [ToJson β] (family : String) (decideRow : α → β)
    (bank : List (String × α)) (args : List String) : IO UInt32 := do
  match args with
  | [] => replay family decideRow (← IO.getStdin) (← IO.getStdout) 0
  | ["--emit"] =>
    if bank.isEmpty then throw (IO.userError s!"oracle: empty {family} bank")
    let rows := bank.map fun (id, input) =>
      (row family (toJson input) (toJson (decideRow input))).setObjVal! "id" (toJson id)
    IO.println (toJson rows).compress
    return 0
  | _ => throw (IO.userError "oracle: expected no arguments or --emit")

end OmpKit.OracleSupport
