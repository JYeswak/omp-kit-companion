import Lean

open Lean
namespace OmpKit.OracleSupport

private def row (family : String) (input expected : Json) : Json :=
  Json.mkObj [("family", toJson family), ("input", input), ("expected", expected)]

private def checkKeys (line : String) (json : Json) (wanted : List String) : IO Unit := do
  let obj ← match json.getObj? with
    | .ok obj => pure obj
    | .error why => throw (IO.userError s!"oracle: malformed row {line}: {why}")
  let keys := obj.foldl (init := []) (fun acc k _ => k :: acc)
  if keys.length != wanted.length || !wanted.all (fun k => keys.contains k) then
    throw (IO.userError s!"oracle: row keys must be exactly {wanted}: {line}")

partial def replay [FromJson α] [ToJson β] (family : String) (decideRow : α → β)
    (stdin stdout : IO.FS.Stream) (count : Nat) : IO UInt32 := do
  let line ← stdin.getLine
  if line.isEmpty then
    if count == 0 then
      IO.eprintln s!"oracle: no inputs for {family}"
      return 1
    return 0
  if line.toList.all Char.isWhitespace then
    throw (IO.userError s!"oracle: blank {family} row {count}")
  match Json.parse line with
  | .ok json =>
    checkKeys line json ["family", "input"]
    let familyJson ← match json.getObjVal? "family" with
      | .ok value => pure value
      | .error why => throw (IO.userError s!"oracle: malformed family in row {count}: {why}")
    let requested ← match familyJson.getStr? with
      | .ok value => pure value
      | .error why => throw (IO.userError s!"oracle: malformed family in row {count}: {why}")
    if requested != family then
      throw (IO.userError s!"oracle: expected family {family}, got {requested}")
    let exact ← match json.getObjVal? "input" with
      | .ok value => pure value
      | .error why => throw (IO.userError s!"oracle: malformed {family} row {count}: {why}")
    let input ← match fromJson? (α := α) exact with
      | .ok value => pure value
      | .error why => throw (IO.userError s!"oracle: malformed {family} row {count}: {why}")
    stdout.putStrLn (row family exact (toJson (decideRow input))).compress
    replay family decideRow stdin stdout (count + 1)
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
