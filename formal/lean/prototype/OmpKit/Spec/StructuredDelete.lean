namespace OmpKit

/-- Normalized irreversible-edit decision. Stock advisory never refuses. Promotion, raw wire extraction, filesystem/Git evidence and receipt verification are adapter responsibilities. An unbounded promoted source removal never trusts an approval. -/
inductive Mode where
  | advisory | promoted
  deriving DecidableEq, Repr

inductive Recoverability where
  | recoverable | unrecoverable
  deriving DecidableEq, Repr

/-- The six values of `ApprovalStanding` in `extensions/delete-effect-admission.ts`. -/
inductive Standing where
  | valid | missing | denied | pending | stale | mismatched
  deriving DecidableEq, Repr

structure EditDecision where
  mode : Mode
  /-- The classifier reported a source-removing effect for this call. -/
  removesSource : Bool
  /-- False when the effect is uncertain: its path or destination could not be bounded. -/
  bounded : Bool
  recoverability : Recoverability
  standing : Standing
  deriving DecidableEq, Repr

def refuses (d : EditDecision) : Bool :=
  d.mode == .promoted && d.removesSource &&
    (!d.bounded || (d.recoverability == .unrecoverable && d.standing != .valid))

theorem refuses_iff (d : EditDecision) :
    refuses d = true ↔
      d.mode = .promoted ∧ d.removesSource = true ∧
        (d.bounded = false ∨ (d.recoverability = .unrecoverable ∧ d.standing ≠ .valid)) := by
  rcases d with ⟨mode, removes, bounded, recoverability, standing⟩
  cases mode <;> cases removes <;> cases bounded <;> cases recoverability <;> cases standing <;> decide

theorem advisory_never_refuses (d : EditDecision) (h : d.mode = .advisory) : refuses d = false := by
  simp [refuses, h]

theorem ordinary_edit_never_refuses (d : EditDecision) (h : d.removesSource = false) :
    refuses d = false := by
  simp [refuses, h]

theorem recoverable_bounded_never_refuses (d : EditDecision)
    (hr : d.recoverability = .recoverable) (hb : d.bounded = true) : refuses d = false := by
  simp [refuses, hr, hb]

theorem promoted_unrecoverable_admits_only_valid (d : EditDecision)
    (hm : d.mode = .promoted) (hs : d.removesSource = true) (hb : d.bounded = true)
    (hr : d.recoverability = .unrecoverable) : refuses d = false ↔ d.standing = .valid := by
  rcases d with ⟨mode, removes, bounded, recoverability, standing⟩
  simp only at hm hs hb hr
  subst hm hs hb hr
  cases standing <;> decide

theorem refuses_iff_witness :
    refuses ⟨.promoted, true, true, .unrecoverable, .stale⟩ = true ∧
      refuses ⟨.promoted, true, true, .unrecoverable, .valid⟩ = false ∧
      refuses ⟨.advisory, true, false, .unrecoverable, .missing⟩ = false ∧
      refuses ⟨.promoted, true, true, .recoverable, .missing⟩ = false := ⟨rfl, rfl, rfl, rfl⟩

theorem promoted_unbounded_refuses (d : EditDecision)
    (hm : d.mode = .promoted) (hs : d.removesSource = true) (hb : d.bounded = false) :
    refuses d = true := by
  simp [refuses, hm, hs, hb]

end OmpKit
