namespace OmpKit

/-- Classified input to citation sentence dispatch (R4-FABLE-06). A box may yield
both a prose span and an operand span. This does not prove markdown parsing; in
particular the adapter must preserve prose following a declaration token list. -/
inductive Span where
  | boxOperand | boxRestatesOperand
  | pathsValue (onlyPathTokens : Bool) | plantParentValue (wellFormed : Bool)
  | tableRow | foreignFence | reviewRecord
  | prose (fact : Bool)
  deriving DecidableEq, Repr

structure CitationInput where
  inWorkItem : Bool
  span : Span

/-- A `true` span does not reach citation sentence dispatch. -/
def skipSpan (inWorkItem : Bool) : Span → Bool
  | .tableRow | .foreignFence | .reviewRecord => true
  | .boxOperand | .boxRestatesOperand => inWorkItem
  | .pathsValue ok | .plantParentValue ok => inWorkItem && ok
  | .prose _ => false

theorem citation_exemption_iff (inWorkItem : Bool) (s : Span) :
    skipSpan inWorkItem s = true ↔
      (s = .tableRow ∨ s = .foreignFence ∨ s = .reviewRecord) ∨
      (inWorkItem = true ∧ (s = .boxOperand ∨ s = .boxRestatesOperand ∨
        s = .pathsValue true ∨ s = .plantParentValue true)) := by
  cases inWorkItem <;> cases s <;> simp [skipSpan]

theorem prose_is_never_exempt (inWorkItem fact : Bool) :
    skipSpan inWorkItem (.prose fact) = false := rfl

theorem malformed_declaration_is_not_exempt (inWorkItem : Bool) :
    skipSpan inWorkItem (.pathsValue false) = false ∧
      skipSpan inWorkItem (.plantParentValue false) = false := by
  cases inWorkItem <;> exact ⟨rfl, rfl⟩

theorem citation_exemption_iff_witness :
    skipSpan true .boxOperand = true ∧ skipSpan true (.pathsValue false) = false ∧
      skipSpan false .boxOperand = false := ⟨rfl, rfl, rfl⟩

theorem prose_is_never_exempt_witness : skipSpan true (.prose true) = false := rfl

theorem malformed_declaration_is_not_exempt_witness :
    skipSpan true (.plantParentValue false) = false ∧
      skipSpan true (.plantParentValue true) = true := ⟨rfl, rfl⟩

end OmpKit
