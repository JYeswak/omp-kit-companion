namespace OmpKit

/-- R1-INTEGRATION spec-first: the receipt reducer is absent at the pin. Exact exports follow
`scripts/fresh-gate.sh`; this model starts after the producer canonicalizes slug/index order.
Invocation, review, source capture and exact bytes are independently verified outside the pure reducer. -/
structure IntegrationRow where
  slug : String
  index : Nat
  argvRef : String
  expectedRc : Int
  sourceSha : String
  executed : Bool
  observedRc : Int
  deriving DecidableEq, Repr

def controlKey (r : IntegrationRow) : String × Nat × String × Int :=
  (r.slug, r.index, r.argvRef, r.expectedRc)

def integrationReady (source expectedSource : String) (catalog : List (String × Nat × String × Int))
    (rows : List IntegrationRow) : Bool :=
  source == expectedSource && !catalog.isEmpty && rows.map controlKey == catalog &&
    rows.all (fun r => r.executed && r.sourceSha == expectedSource && r.observedRc == r.expectedRc)

theorem integration_receipt_requires_exact_executed_controls (source expectedSource : String)
    (catalog : List (String × Nat × String × Int)) (rows : List IntegrationRow) :
    integrationReady source expectedSource catalog rows = true ↔
      source = expectedSource ∧ catalog ≠ [] ∧ rows.map controlKey = catalog ∧
      (∀ r ∈ rows, r.executed = true ∧ r.sourceSha = expectedSource ∧ r.observedRc = r.expectedRc) := by
  simp [integrationReady, Bool.and_eq_true, and_assoc]

/-- A validated catalog limits each slug/index slot to one execution, even if argv differs. -/
theorem integration_no_duplicate_slots (source expectedSource : String)
    (catalog : List (String × Nat × String × Int)) (rows : List IntegrationRow)
    (unique : (catalog.map (fun k => (k.1, k.2.1))).Nodup)
    (accepted : integrationReady source expectedSource catalog rows = true) :
    (rows.map (fun r => (r.slug, r.index))).Nodup := by
  have exactKeys := ((integration_receipt_requires_exact_executed_controls source expectedSource catalog rows).mp accepted).2.2.1
  rw [← exactKeys, List.map_map] at unique
  exact unique

private def witnessRow : IntegrationRow := ⟨"step", 0, "argv", 1, "main", true, 1⟩

theorem integration_receipt_requires_exact_executed_controls_witness :
    integrationReady "main" "main" [controlKey witnessRow] [witnessRow] = true := rfl

theorem integration_no_duplicate_slots_witness :
    ([(witnessRow.slug, witnessRow.index)] : List (String × Nat)).Nodup ∧
      integrationReady "main" "main" [controlKey witnessRow] [witnessRow] = true := by decide

end OmpKit
