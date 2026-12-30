import Lean

namespace OmpKit

/-- Counts one explicitly declared, normalized write. Tests and release bookkeeping
are excluded; citing a helper does not declare it. A declared extensionless or helper
file can count. The TypeScript report owns UNKNOWN for an absent declaration. -/
def productPath (declared validPath testPath bookkeeping : Bool) : Bool :=
  declared && validPath && !(testPath || bookkeeping)

theorem width_excludes_operands (declared validPath testPath bookkeeping : Bool) :
    productPath declared validPath testPath bookkeeping = true ↔
      declared = true ∧ validPath = true ∧ testPath = false ∧ bookkeeping = false := by
  simp [productPath, Bool.and_eq_true, and_assoc]

/-- DUEL-F5: scan split from the token+citation scanner at `src/planning-cite.ts:233-257`. Inputs from exact bounded normalized blob reads are never replaced with working-tree bytes. The model isolates ambiguity, not Git I/O. -/
inductive AnchorRead where
  | unreadable | truncated | matches (count : Nat)
  deriving DecidableEq, Repr, Lean.FromJson, Lean.ToJson

inductive AnchorOutcome where
  | unreadable | truncated | missing | unique | ambiguous
  deriving DecidableEq, Repr

def reanchor : AnchorRead → AnchorOutcome
  | .unreadable => .unreadable
  | .truncated => .truncated
  | .matches 0 => .missing
  | .matches 1 => .unique
  | .matches (_ + 2) => .ambiguous

theorem reanchor_requires_unique_pinned_match (reading : AnchorRead) :
    reanchor reading = .unique ↔ reading = .matches 1 := by
  cases reading with
  | unreadable => simp [reanchor]
  | truncated => simp [reanchor]
  | «matches» n => cases n with
    | zero => simp [reanchor]
    | succ n => cases n <;> simp [reanchor]

structure SurveyRow where
  «class» : Option String
  what : String
  applies_to : String
  repo : String
  deriving DecidableEq, Lean.FromJson, Lean.ToJson

/-- Models K4-F05's common operational-input prefilter only, not normalization,
cross-repo grouping, or the existing-reference filter. -/
def operationalRows (entries : List SurveyRow) : List SurveyRow :=
  entries.filter (·.class != some "OTHER:fleet_survey")

theorem historical_survey_does_not_change_operational_rows (before after : List SurveyRow)
    (row : SurveyRow) (historical : row.class = some "OTHER:fleet_survey") :
    operationalRows (before ++ row :: after) = operationalRows (before ++ after) := by
  simp [operationalRows, historical]

theorem width_excludes_operands_witness : productPath true true false false = true := rfl

theorem reanchor_requires_unique_pinned_match_witness :
    reanchor (.matches 1) = .unique := rfl

theorem historical_survey_does_not_change_operational_rows_witness :
    let first : SurveyRow := ⟨some "CAPTURE:first", "first", "fleet", "repo-a"⟩
    let history : SurveyRow := ⟨some "OTHER:fleet_survey", "looks actionable", "fleet", "repo-b"⟩
    let last : SurveyRow := ⟨none, "last", "repo", "repo-a"⟩
    operationalRows [first, history, last] = [first, last] := rfl
end OmpKit
