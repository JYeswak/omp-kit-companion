import OmpKit.OracleSupport
import OmpKit.Spec.IntegrationReceipt

open Lean OmpKit OmpKit.OracleSupport

deriving instance FromJson, ToJson for IntegrationRow

private structure Case where
  source : String
  expectedSource : String
  catalog : List (String × Nat × String × Int)
  rows : List IntegrationRow
  deriving FromJson, ToJson

private def bank : List (String × Case) :=
  let a : IntegrationRow := ⟨"first", 0, "argv-a", 0, "main", true, 0⟩
  let b : IntegrationRow := ⟨"second", 0, "argv-b", 1, "main", true, 1⟩
  let catalog := [controlKey a, controlKey b]
  let cases := [("exact", "main", catalog, [a, b]), ("empty catalog", "main", [], []),
    ("missing", "main", catalog, [a]), ("duplicate", "main", catalog, [a, a]),
    ("reordered", "main", catalog, [b, a]),
    ("not executed", "main", catalog, [a, { b with executed := false }]),
    ("wrong observed rc", "main", catalog, [a, { b with observedRc := 0 }]),
    ("wrong declared rc", "main", catalog, [a, { b with expectedRc := 0, observedRc := 0 }]),
    ("mixed source", "main", catalog, [a, { b with sourceSha := "other" }]),
    ("wrong argv", "main", catalog, [a, { b with argvRef := "other" }]),
    ("wrong source", "other", catalog, [a, b])]
  cases.map fun (id, source, catalog, rows) => (id, ⟨source, "main", catalog, rows⟩)

def main : List String → IO UInt32 :=
  run "integration-receipt" (fun r : Case => integrationReady r.source r.expectedSource r.catalog r.rows) bank
