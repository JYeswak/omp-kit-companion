import Lean

open Lean

private def allowed : List Name := [``propext, ``Classical.choice, ``Quot.sound]

private def audit (names : List Name) : CoreM Bool := do
  let env ← getEnv
  for n in names do
    match env.find? n with
    | some (.thmInfo _) => pure ()
    | _ => throwError "audit: registered name is not a theorem: {n}"
  let mut good := true
  for n in names do
    match (← getEnv).find? n with
    | some (.thmInfo _) =>
      let axioms ← collectAxioms n
      let extra := axioms.toList.filter (fun a => !allowed.contains a)
      IO.println (Json.mkObj [("theorem", toJson n.toString),
        ("axioms", toJson (axioms.map Name.toString)),
        ("unexpected", toJson (extra.map Name.toString))]).compress
      good := good && extra.isEmpty
    | _ => throwError "audit: registered name is not a theorem: {n}"
  return good

private def runAudit (args : List String) : IO UInt32 := do
  let mod :: names := args
    | throw (IO.userError "audit: expected module then nonempty theorem registry")
  if names.isEmpty || (names.eraseDups.length != names.length) then
    throw (IO.userError "audit: empty or duplicate theorem registry")
  initSearchPath (← findSysroot)
  let env ← importModules #[{ module := mod.toName }] {}
  let clean ← (audit (names.map String.toName)).toIO'
    { fileName := "Audit.lean", fileMap := default } { env }
  return if clean then 0 else 1

def main (args : List String) : IO UInt32 := do
  try
    runAudit args
  catch error =>
    IO.eprintln s!"audit: unjudged: {error}"
    return 2
