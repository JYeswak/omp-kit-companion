import Lean

namespace OmpKit

/-- DUEL-A1's pure durable summary for one unique preassigned idea. `src/verify.ts:2311-2424` owns native child acceptance, not the joined durable outcome. Unknown observations cannot prove status. -/
def durable (cut nativeChild exactExpected unchangedNeighbor due : Bool) : Bool :=
  cut && nativeChild && exactExpected && unchangedNeighbor && due

theorem durable_requires_all_readbacks (cut nativeChild exactExpected unchangedNeighbor due : Bool) :
    durable cut nativeChild exactExpected unchangedNeighbor due = true ↔
      cut = true ∧ nativeChild = true ∧ exactExpected = true ∧ unchangedNeighbor = true ∧ due = true := by
  simp [durable, Bool.and_eq_true, and_assoc]

/-- R1-SUCCESSOR's planned branch immediately before `src/next.ts:202`. Closed/eligible evidence joins are normalized by the separate reader; see `src/project-add.ts:1097-1129` and `src/planning-convert.ts:2195` at 5167162f32. Strings are opaque values: no digest security property is asserted. The proposed action does not execute or consume anything. -/
structure TerminalEvidence where
  known : Bool
  drained : Bool
  active : Bool
  configuredGoal : String
  latestGoal : String
  landedRevision : String
  bindingInputs : List String
  candidatePlan : String
  deriving DecidableEq, Repr, Lean.FromJson, Lean.ToJson

def successor (e : TerminalEvidence) : Option (String × List String × String) :=
  if e.known && e.drained && e.active && e.configuredGoal == e.latestGoal then
    some (e.landedRevision, e.bindingInputs, e.candidatePlan)
  else none

theorem successor_binds_complete_terminal_evidence (e : TerminalEvidence) (revision : String)
    (bindingInputs : List String) (candidatePlan : String) :
    successor e = some (revision, bindingInputs, candidatePlan) ↔
    e.known = true ∧ e.drained = true ∧ e.active = true ∧ e.configuredGoal = e.latestGoal ∧
    revision = e.landedRevision ∧ bindingInputs = e.bindingInputs ∧ candidatePlan = e.candidatePlan := by
  unfold successor
  split <;> simp_all [Bool.and_eq_true, and_assoc] <;> constructor <;> rintro ⟨a, b, c⟩ <;> exact ⟨a.symm, b.symm, c.symm⟩

/-- A landed revision by itself does not fix the evidence or the candidate. -/
example :
    let e : TerminalEvidence := ⟨true, true, true, "g", "g", "rev", ["binding"], "draft-a.md"⟩
    successor e ≠ successor { e with candidatePlan := "draft-b.md" } := by decide

theorem durable_requires_all_readbacks_witness : durable true true true true true = true := rfl

theorem successor_binds_complete_terminal_evidence_witness :
    successor ⟨true, true, true, "g", "g", "rev", ["binding"], "plan.md"⟩ =
      some ("rev", ["binding"], "plan.md") := rfl
end OmpKit
