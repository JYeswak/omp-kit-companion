import Lean

namespace OmpKit

/-- `src/bead-pipeline.ts:3330-3354` at 5167162f32: booleans from the existing parser and path/declaration checks, not raw markdown. An undefined declaration (not requested by caller) and null (missing) are different. -/
structure Admission where
  unreplayable : Bool
  nonempty : Bool
  live : Bool
  liveUnrunnable : Bool
  liveNonempty : Bool
  control : Bool
  planted : Bool
  uncovered : Bool
  build : Bool
  decl : Option Bool -- none = undefined, some false = null, some true = valid declaration shape
  parentProblem : Bool
  deriving DecidableEq, Repr, Lean.FromJson, Lean.ToJson

inductive Verdict where
  | unreplayable | empty | liveUnrunnable | liveEmpty | noControl | noPlanted | uncovered
  | noDeclaration | parentProblem | accept
  deriving DecidableEq, Repr

def admit (i : Admission) : Verdict :=
  if i.unreplayable then .unreplayable else
  if !i.nonempty then .empty else
  if i.live && i.liveUnrunnable then .liveUnrunnable else
  if i.live && !i.liveNonempty then .liveEmpty else
  if !i.control then .noControl else
  if !i.planted then .noPlanted else
  if i.uncovered then .uncovered else
  if i.build && i.decl == some false then .noDeclaration else
  if i.build && i.decl.isSome && i.parentProblem then .parentProblem else .accept

/-- Independently stated successful shape. This excludes no-build cases from parent checks. -/
def AdmittedShape (i : Admission) : Prop :=
  i.unreplayable = false ∧ i.nonempty = true ∧
  (i.live = false ∨ (i.liveUnrunnable = false ∧ i.liveNonempty = true)) ∧
  i.control = true ∧ i.planted = true ∧ i.uncovered = false ∧
  (i.build = false ∨ (i.decl ≠ some false ∧ (i.decl = none ∨ i.parentProblem = false)))

theorem admission_iff_declared_shape (i : Admission) :
    admit i = .accept ↔ AdmittedShape i := by
  rcases i with ⟨bad, nonempty, live, liveBad, liveNonempty, control, planted, uncovered, build, decl, parent⟩
  cases live <;> cases build <;> cases decl <;>
    simp [admit, AdmittedShape] <;> split <;> simp_all
  all_goals repeat' first | split | simp_all

/-- DUEL-FB1's target at the pure handoff before the historical stock reader (`src/lessons.ts:340-355` at 5167162f32). Native and endorsement inputs represent already independently verified proof objects, never strings asserted in lesson bytes. -/
inductive Provenance where
  | native (row : String)
  | endorsed (row author verifier : String)
  | unverified
  deriving DecidableEq, Repr, Lean.FromJson, Lean.ToJson

def guidance (id : String) : Provenance → Bool
  | .native row => row == id
  | .endorsed row author verifier => row == id && author != verifier
  | .unverified => false

theorem guidance_requires_bound_provenance (id : String) (p : Provenance) (h : guidance id p = true) :
    (p = .native id) ∨ (∃ author verifier, p = .endorsed id author verifier ∧ author ≠ verifier) := by
  cases p with
  | unverified => simp [guidance] at h
  | native row =>
    simp [guidance] at h
    exact Or.inl (congrArg Provenance.native h)
  | endorsed row author verifier =>
    simp [guidance, Bool.and_eq_true] at h
    exact Or.inr ⟨author, verifier, congrArg (fun r => Provenance.endorsed r author verifier) h.1, h.2⟩

theorem guidance_iff_bound_provenance (id : String) (p : Provenance) :
    guidance id p = true ↔
      (p = .native id) ∨ (∃ author verifier, p = .endorsed id author verifier ∧ author ≠ verifier) := by
  constructor
  · exact guidance_requires_bound_provenance id p
  · rintro (rfl | ⟨author, verifier, rfl, distinct⟩)
    · simp [guidance]
    · simp [guidance, distinct]

/-- K4-F01's final guidance predicate over the status of `src/lessons.ts:498-510` and DUEL-FB1's separate provenance. Size, rendering and OMP delivery are operational checks. -/
def stockGuidance (active excluded trusted : Bool) : Bool := active && !excluded && trusted

theorem stock_guidance_requires_active_trusted (active excluded trusted : Bool) :
    stockGuidance active excluded trusted = true ↔
      active = true ∧ excluded = false ∧ trusted = true := by
  simp [stockGuidance, Bool.and_eq_true, and_assoc]

theorem admission_iff_declared_shape_witness :
    admit ⟨false, true, true, false, true, true, true, false, true, some true, false⟩ =
      .accept := rfl

theorem guidance_iff_bound_provenance_witness :
    guidance "row" (.endorsed "row" "author" "reviewer") = true := rfl

theorem stock_guidance_requires_active_trusted_witness :
    stockGuidance true false true = true := rfl
end OmpKit
