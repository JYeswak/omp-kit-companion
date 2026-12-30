namespace OmpKit

/-- Identities are canonical forms; the adapter owns trimming and case folding and the bank tests it. -/
def recordedReviewer (live flag env : Option String) (authors : List String) : Option String := do
  let actor ← live
  if actor == "" then none
  else if flag.isSome && flag != some actor then none
  else if env.isSome && env != some actor then none
  else if authors.contains actor then none
  else some actor

theorem recorded_reviewer_iff (live flag env : Option String) (authors : List String) (actor : String) :
    recordedReviewer live flag env authors = some actor ↔
      live = some actor ∧ actor ≠ "" ∧ (flag = none ∨ flag = some actor) ∧ (env = none ∨ env = some actor) ∧
        actor ∉ authors := by
  cases live with
  | none => simp [recordedReviewer]
  | some seat =>
    cases flag <;> cases env <;> simp [recordedReviewer] <;> grind

theorem author_is_never_recorded (live flag env : Option String) (authors : List String) (actor : String)
    (h : actor ∈ authors) : recordedReviewer live flag env authors ≠ some actor := by
  intro recorded
  exact ((recorded_reviewer_iff live flag env authors actor).mp recorded).2.2.2.2 h

theorem recorded_reviewer_iff_witness :
    recordedReviewer (some "reviewer") (some "reviewer") none ["author"] = some "reviewer" ∧
      recordedReviewer (some "author") none none ["author"] = none ∧
      recordedReviewer (some "") none none [] = none := by decide

end OmpKit
