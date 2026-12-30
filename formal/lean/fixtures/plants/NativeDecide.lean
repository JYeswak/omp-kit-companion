/-! Separately compiled planted negative: `native_decide` generates a new axiom. -/

private theorem viaNative : (2 : Nat) = 2 := by native_decide

theorem plantedNative : (2 : Nat) = 2 := viaNative
