import Lean

namespace OmpKit

inductive Currency where
  | active | history | cycle | notApplicable | targetMissing | correctionInvalid
  | documentMissing | documentStale
  deriving DecidableEq, Repr

inductive Unresolved where
  | notApplicable | targetMissing | correctionInvalid | documentMissing | documentStale | idConflict
  deriving DecidableEq, Repr, Lean.FromJson, Lean.ToJson

inductive Edge where
  | tip | row (to : Nat) | doc (supported present contentMatches : Bool) | invalid (reason : Unresolved)
  deriving DecidableEq, Repr, Lean.FromJson, Lean.ToJson

def unresolvedCurrency : Unresolved → Currency
  | .notApplicable => .notApplicable
  | .targetMissing => .targetMissing
  | .correctionInvalid | .idConflict => .correctionInvalid
  | .documentMissing => .documentMissing
  | .documentStale => .documentStale

/-- Empty fields cannot erase present fields. A conflict remains unresolved. -/
def mergeCurrencyEdge (old new : Edge) : Edge :=
  match old, new with
  | .invalid .idConflict, _ | _, .invalid .idConflict => .invalid .idConflict
  | .tip, e | e, .tip => e
  | e, f => if e = f then e else .invalid .idConflict

/-- K4-F06's content-verifying alternative to `src/lessons.ts:476-481` at 5167162f32.
` supported = false` is the remove-DOC-target branch when the measurement admits it.
The model normalizes both unsupported and absent to a non-history status. -/
def docCurrency (supported present matching : Bool) : Currency :=
  if supported && present then if matching then .history else .documentStale else .documentMissing

theorem document_history_requires_content (supported present matching : Bool) :
    docCurrency supported present matching = .history ↔
      supported = true ∧ present = true ∧ matching = true := by
  cases supported <;> cases present <;> cases matching <;> decide

def inheritCurrency : Currency → Currency
  | .active => .history
  | status => status

/-- A normalized graph has one key per non-CHECKIN, non-CORRECTION row.
`src/lessons.ts:429-454` handles IDs/correction order before this walk. `next` represents the
resulting applicable node's target and error, not raw bytes. `pending` starts with all keys;
a present key is consumed only on following an edge, matching `visiting.add` at 469.
Missing target, prior error/applicability, tip, document branch and history backpropagation
map to 470-497. Fold duplicate occurrences to one edge first; raw correction validation
and first-occurrence order are checked by the TypeScript boundary. The full key list is
fixed while `pending` shrinks, so a missing successor is not a revisit.
This single-start model is total by `pending.length`, not guessed fuel. -/
def walkCurrency (next : Nat → Edge) (keys pending : List Nat) (current : Nat) : Currency :=
  if _present : current ∈ pending then
    match next current with
    | .tip => .active
    | .doc supported present matching => docCurrency supported present matching
    | .invalid reason => unresolvedCurrency reason
    | .row target =>
      if target ∈ keys then inheritCurrency (walkCurrency next keys (pending.erase current) target)
      else .targetMissing
  else .cycle
termination_by pending.length
decreasing_by
  rw [List.length_erase_of_mem _present]
  cases pending with
  | nil => simp at _present
  | cons x xs => simp

/-- A trace records followed, existing row edges up to the first revisit. -/
inductive Revisits (next : Nat → Edge) (keys : List Nat) : List Nat → Nat → Prop where
  | seen {pending current} : current ∉ pending → Revisits next keys pending current
  | hop {pending current target} : current ∈ pending → next current = .row target →
      target ∈ keys → Revisits next keys (pending.erase current) target → Revisits next keys pending current

def normalizedCurrency (occurrences : Array (List Edge)) : List Currency :=
  let next := fun i => (occurrences[i]?.getD [.invalid .targetMissing]).foldl mergeCurrencyEdge .tip
  let keys := List.range occurrences.size
  keys.map (walkCurrency next keys keys)

theorem currency_cycle_is_unresolved (next : Nat → Edge) (keys pending : List Nat) (current : Nat)
    (trace : Revisits next keys pending current) :
    walkCurrency next keys pending current = .cycle := by
  induction trace with
  | seen absent => rw [walkCurrency, dite_eq_right absent]
  | @hop pending current target present edge known _ ih =>
    rw [walkCurrency, dite_eq_left present, edge]
    change (if target ∈ keys then inheritCurrency (walkCurrency next keys (pending.erase current) target)
      else Currency.targetMissing) = .cycle
    simp only [ite_eq_left known, ih, inheritCurrency]

theorem superseded_row_is_never_active (next : Nat → Edge) (keys pending : List Nat)
    (current target : Nat) (edge : next current = .row target) :
    walkCurrency next keys pending current ≠ .active := by
  rw [walkCurrency]
  split
  · rw [edge]
    change (if target ∈ keys then inheritCurrency (walkCurrency next keys (pending.erase current) target)
      else Currency.targetMissing) ≠ .active
    by_cases known : target ∈ keys
    · rw [ite_eq_left known]
      cases walkCurrency next keys (pending.erase current) target <;> decide
    · rw [ite_eq_right known]
      decide
  · simp

theorem document_history_requires_content_witness : docCurrency true true true = .history := rfl

/-- The hypothesis is inhabited by a nontrivial two-node cycle. -/
theorem currency_cycle_is_unresolved_witness :
    Revisits (fun n => if n == 0 then .row 1 else .row 0) [0, 1] [0, 1] 0 :=
  .hop (by decide) rfl (by decide) (.hop (by decide) rfl (by decide) (.seen (by decide)))

theorem superseded_row_is_never_active_witness :
    walkCurrency (fun i => if i == 0 then mergeCurrencyEdge (.row 1) .tip else .tip)
      [0, 1] [0, 1] 0 ≠ .active :=
  superseded_row_is_never_active _ _ _ 0 1 rfl
end OmpKit
