import Lean

namespace Conveyor

abbrev RepoId := String
abbrev TrackerId := String
abbrev RunId := String
abbrev NativeId := String
abbrev Actor := String
abbrev Ref := String
abbrev Digest := String
abbrev Family := String
abbrev StepIx := Nat
abbrev Tick := Nat
abbrev Epoch := Nat

structure Key where
  repo : RepoId
  tracker : TrackerId
  run : RunId
  op : NativeId
  family : Family
  deriving DecidableEq, Repr

structure Subject where
  key : Key
  ref : Ref
  base : Digest
  head : Digest
  original : Digest
  deriving DecidableEq, Repr

inductive Kind where
  | publish | verify | nativeClose | credit | rescue | cancel | issueWrite | coverage
  deriving DecidableEq, Repr

structure Event where
  id : NativeId
  subject : Subject
  kind : Kind
  actor : Actor
  author : Actor
  runOwner : Actor
  epoch : Epoch
  atTick : Tick
  originalComplete : Bool
  liveRequired : Bool
  liveExact : Bool
  deriving DecidableEq, Repr

abbrev Trace := List Event

structure Coverage where
  key : Key
  startTick : Tick
  stopTick : Tick
  journalEnd : Tick
  nativeEnd : Tick
  refEnd : Tick
  deriving DecidableEq, Repr

def At (τ : Trace) (i : StepIx) (e : Event) : Prop := τ[i]? = some e
def Before (τ : Trace) (i : StepIx) (e : Event) : Prop := ∃ j : StepIx, j < i ∧ At τ j e

structure VectorRow where
  family : String
  caseId : String
  input : Lean.Json
  expected : Lean.Json

theorem bootstrap_inhabited : ∃ n : Nat, n = 0 := ⟨0, rfl⟩

open Lean

structure AuditEntry where
  moduleName : Name
  declarations : Array Name

def auditInventory : Array AuditEntry := #[
  ⟨`Audit, #[`Conveyor.bootstrap_inhabited]⟩
]

private def validateInventory : IO Unit := do
  if auditInventory.isEmpty then
    throw <| IO.userError "AUDIT_EMPTY_INVENTORY"
  let mut modules : NameSet := {}
  let mut declarations : NameSet := {}
  for row in auditInventory do
    if modules.contains row.moduleName then
      throw <| IO.userError s!"AUDIT_DUPLICATE_MODULE module={row.moduleName}"
    if row.declarations.isEmpty then
      throw <| IO.userError s!"AUDIT_EMPTY_MODULE module={row.moduleName}"
    modules := modules.insert row.moduleName
    for name in row.declarations do
      if declarations.contains name then
        throw <| IO.userError s!"AUDIT_DUPLICATE_DECLARATION module={row.moduleName} theorem={name}"
      declarations := declarations.insert name

private def audit : IO Unit := do
  unless Lean.versionString == "4.37.1" do
    throw <| IO.userError s!"AUDIT_VERSION_MISMATCH expected=4.37.1 actual={Lean.versionString}"
  validateInventory
  Lean.initSearchPath (← Lean.findSysroot)
  let allowed := #[`propext, `Quot.sound, `Classical.choice]
  for row in auditInventory do
    let env ← try Lean.importModules #[{module := row.moduleName}] {}
      catch error => throw <| IO.userError s!"AUDIT_IMPORT_FAILED module={row.moduleName}: {error}"
    for name in row.declarations do
      let subject := s!"module={row.moduleName} theorem={name}"
      let owner := (env.getModuleIdxFor? name).bind fun idx => env.header.moduleNames[idx.toNat]?
      unless owner == some row.moduleName do
        throw <| IO.userError s!"AUDIT_MISSING_DECLARATION {subject}"
      unless (env.find? name matches some (.thmInfo _)) do
        throw <| IO.userError s!"AUDIT_NOT_THEOREM {subject}"
      let axioms ← Core.CoreM.toIO' (collectAxioms name) {fileName := "Audit.lean", fileMap := default} {env}
      for dependency in axioms do
        unless allowed.contains dependency do
          throw <| IO.userError s!"AUDIT_AXIOM_REFUSED {subject} axiom={dependency}"
      IO.println s!"AUDIT_OK {subject}"

end Conveyor

def main : IO UInt32 := do
  try
    Conveyor.audit
    return 0
  catch error =>
    IO.eprintln (toString error)
    return 1
