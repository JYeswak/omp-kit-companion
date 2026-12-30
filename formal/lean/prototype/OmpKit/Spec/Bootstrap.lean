theorem gate_bootstrap (b : Bool) (h : b = true) : (b && true) = true := by
  simp [h]

theorem gate_bootstrap_witness : ∃ b : Bool, b = true := ⟨true, rfl⟩
