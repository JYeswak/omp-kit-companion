import OmpKit.OracleSupport
import OmpKit.Spec.StructuredDelete

open Lean OmpKit OmpKit.OracleSupport

deriving instance FromJson, ToJson for Mode, Recoverability, Standing, EditDecision

private def bank : List (String × EditDecision) := Id.run do
  let mut rows := []
  for m in [Mode.advisory, .promoted] do
    for s in [false, true] do
      for b in [false, true] do
        for r in [Recoverability.recoverable, .unrecoverable] do
          for a in [Standing.valid, .missing, .denied, .pending, .stale, .mismatched] do
            rows := (s!"{repr m}/{s}/{b}/{repr r}/{repr a}", ⟨m,s,b,r,a⟩) :: rows
  return rows.reverse

def main : List String → IO UInt32 := run "delete" refuses bank
