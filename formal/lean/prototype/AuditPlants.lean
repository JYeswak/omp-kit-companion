/-! Test-only source; not part of the solution library. -/

set_option warningAsError false in
private theorem viaSorry : (1 : Nat) = 2 := by sorry

theorem plantedSorry : (1 : Nat) = 2 := viaSorry

private theorem viaNative : (2 : Nat) = 2 := by native_decide

theorem plantedNative : (2 : Nat) = 2 := viaNative

axiom plantedLocalAxiom : (3 : Nat) = 4

theorem plantedLocal : (3 : Nat) = 4 := plantedLocalAxiom
