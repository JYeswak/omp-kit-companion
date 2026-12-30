import OmpKit.Currency
import OmpKit.Decision
import OmpKit.Evidence
import OmpKit.Planning

open Lean
open OmpKit

/-- Prototype fixture bank. Expected values are computed by the functions the proofs name.
Production splits this bank by family and runs each explicit generator from CI. -/
def waveCase (family name : String) (input expected : Json) : Json :=
  Json.mkObj [("family", toJson family), ("name", toJson name), ("input", input), ("expected", expected)]

def caseLabel {α : Type} [Repr α] (p : α) : Json := toJson (reprStr p)

def waveCases : List Json := Id.run do
  let bs := [false, true]
  let mut rows := []
  let base : Admission := ⟨false, true, false, false, false, true, true, false, true, some true, false⟩
  for (name, spec) in [("admitted", base), ("unreplayable", { base with unreplayable := true }),
      ("empty", { base with nonempty := false }), ("no control", { base with control := false }),
      ("no plant", { base with planted := false }), ("uncovered", { base with uncovered := true }),
      ("no declaration", { base with decl := some false }), ("parent problem", { base with parentProblem := true }),
      ("not requested", { base with decl := none, parentProblem := true }),
      ("live unrunnable", { base with live := true, liveUnrunnable := true }),
      ("no live box", { base with live := true }), ("live control", { base with live := true, liveNonempty := true })] do
    rows := waveCase "admission" name (toJson spec) (caseLabel (admit spec)) :: rows
  for (name, p) in [("unproven", Provenance.unverified), ("native", .native "a"), ("cross-row", .native "b"),
      ("endorsement", .endorsed "a" "writer" "other"), ("self-authored", .endorsed "a" "writer" "writer")] do
    rows := waveCase "lesson-trust" name (Json.mkObj [("id", toJson "a"), ("provenance", toJson p)])
      (toJson (guidance "a" p)) :: rows
  for a in bs do
    for b in bs do
      for c in bs do
        rows := waveCase "document-anchor" "document" (toJson [a, b, c]) (caseLabel (docCurrency a b c)) :: rows
        rows := waveCase "stock-guidance" "handoff" (toJson [a, b, c]) (toJson (stockGuidance a b c)) :: rows
        for d in bs do
          rows := waveCase "width" "normalized path" (toJson [a, b, c, d]) (toJson (productPath a b c d)) :: rows
          for e in bs do
            rows := waveCase "durable" "joined idea" (toJson [a, b, c, d, e]) (toJson (durable a b c d e)) :: rows
  for input in [AnchorRead.unreadable, .truncated, .matches 0, .matches 1, .matches 2] do
    rows := waveCase "reanchor" "bounded read" (toJson input) (caseLabel (reanchor input)) :: rows
  let left : SurveyRow := ⟨some "OTHER:keep", "OTHER:fleet_survey", "fleet", "repo-a"⟩
  let history : SurveyRow := ⟨some "OTHER:fleet_survey", "actual advice", "fleet", "repo-b"⟩
  let right : SurveyRow := ⟨none, "neighbor", "repo", "repo-c"⟩
  for (name, input) in [("between neighbors", [left, history, right]),
      ("history only", [history]), ("no history", [left, right]),
      ("two history rows", [history, left, { history with repo := "repo-c" }])] do
    rows := waveCase "survey" name (toJson input) (toJson (operationalRows input)) :: rows
  for (name, occurrences) in [("self", [[Edge.row 0]]), ("two-cycle", [[.row 1], [.row 0]]),
      ("tail-into-cycle", [[.row 1], [.row 2], [.row 1]]), ("active", [[.tip]]),
      ("chain", [[.row 1], [.tip]]), ("dangling successor", [[.row 7]]),
      ("normalized missing", [[.invalid .targetMissing]]),
      ("stale-correction", [[.invalid .correctionInvalid]]),
      ("bad-document", [[.doc true true false]]),
      ("duplicate before retirement", [[.tip, .tip, .row 1], [.tip]]),
      ("duplicate without target after retirement", [[.tip, .row 1, .tip], [.tip]]),
      ("duplicate with target after retirement", [[.row 1, .row 1], [.tip]]),
      ("benign duplicate", [[.tip, .tip]]),
      ("conflicting targets", [[.row 1, .row 2, .tip], [.tip], [.tip]])] do
    rows := waveCase "currency" name (toJson occurrences)
      (toJson ((normalizedCurrency occurrences.toArray).map reprStr)) :: rows
  let base : TerminalEvidence := ⟨true, true, true, "g", "g", "rev", ["binding"], "draft-a.md"⟩
  for (name, row) in [("same", base), ("again", base), ("unknown", { base with known := false }),
      ("reopened", { base with drained := false }), ("paused", { base with active := false }),
      ("new goal", { base with latestGoal := "g2" }), ("different candidate at same rev", { base with candidatePlan := "draft-b.md" })] do
    rows := waveCase "successor" name (toJson row) (toJson (successor row)) :: rows
  return rows.reverse
