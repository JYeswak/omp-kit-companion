import OmpKit.OracleSupport
import OmpKit.Spec.Citation

open Lean OmpKit OmpKit.OracleSupport

deriving instance FromJson, ToJson for Span, CitationInput

private def bank : List (String × CitationInput) := Id.run do
  let mut rows := []
  for inside in [false, true] do
    for (id, span) in [("box-operand", Span.boxOperand), ("operand-restatement", .boxRestatesOperand),
        ("paths", .pathsValue true), ("paths-prose", .pathsValue false),
        ("plant-parent", .plantParentValue true), ("malformed-parent", .plantParentValue false),
        ("table", .tableRow), ("foreign-fence", .foreignFence), ("review", .reviewRecord),
        ("prose", .prose false), ("explicit-fact", .prose true)] do
      rows := (s!"{inside}/{id}", ⟨inside, span⟩) :: rows
  return rows.reverse

def main : List String → IO UInt32 :=
  run "citation" (fun i : CitationInput => skipSpan i.inWorkItem i.span) bank
