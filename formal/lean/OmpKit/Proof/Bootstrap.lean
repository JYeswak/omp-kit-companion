import OmpKit.Spec.Bootstrap

theorem gate_bootstrap (b : Bool) (h : b = true) : OmpKit.bootstrapGate b = true := by
  simp [OmpKit.bootstrapGate, h]

theorem gate_bootstrap_witness : ∃ b : Bool, OmpKit.bootstrapGate b = true := ⟨true, rfl⟩
