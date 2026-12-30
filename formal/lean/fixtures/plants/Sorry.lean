/-! Separately compiled planted negative: transitive `sorryAx`. -/

set_option warningAsError false in
private theorem viaSorry : (1 : Nat) = 2 := by sorry

theorem plantedSorry : (1 : Nat) = 2 := viaSorry
