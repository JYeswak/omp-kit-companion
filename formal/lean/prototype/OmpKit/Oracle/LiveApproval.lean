import OmpKit.OracleSupport
import OmpKit.Spec.LiveApproval

open Lean OmpKit OmpKit.OracleSupport

private structure Case where
  live : Option String
  flag : Option String
  env : Option String
  authors : List String
  deriving FromJson, ToJson

private def bank : List (String × Case) := Id.run do
  let ids := [none, some "reviewer", some "peer", some "author"]
  let mut rows := []
  for l in ids do
    for f in ids do
      for e in ids do
        for a in [[], ["author"]] do
          rows := (s!"{repr l}/{repr f}/{repr e}/{repr a}", ⟨l,f,e,a⟩) :: rows
  return rows.reverse

def main : List String → IO UInt32 :=
  run "approval" (fun r : Case => recordedReviewer r.live r.flag r.env r.authors)
    (("empty-live", ⟨some "",none,none,[]⟩) :: bank)
