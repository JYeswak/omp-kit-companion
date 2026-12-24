/-
  One-theorem Lean trial for the line slice.
  An expired witness is never shown as a live wait.
-/
theorem expired_is_not_live (expired : Bool) (live : Bool) (h : expired = true) :
    live = false := by
  cases expired <;> simp_all
