import OmpKit.OracleSupport
import OmpKit.Spec.HostedReview

open Lean OmpKit OmpKit.OracleSupport

deriving instance FromJson, ToJson for ReviewerKind, HostedSubject, HostedReview

private structure Case where
  subject : HostedSubject
  review : HostedReview
  deriving FromJson, ToJson

private def bank : List (String × Case) :=
  let s : HostedSubject := ⟨"head", true, ["author"]⟩
  let r : HostedReview := ⟨"reviewer", .person, true, true, false, "head"⟩
  [("exact", ⟨s,r⟩), ("incomplete-authors", ⟨{s with authorsComplete := false},r⟩),
   ("not-approved", ⟨s,{r with approved := false}⟩), ("dismissed", ⟨s,{r with dismissed := true}⟩),
   ("wrong-head", ⟨s,{r with commit := "old"}⟩), ("unauthorized", ⟨s,{r with hasAuthority := false}⟩),
   ("bot", ⟨s,{r with kind := .bot}⟩), ("app", ⟨s,{r with kind := .app}⟩),
   ("unknown-kind", ⟨s,{r with kind := .unknown}⟩), ("empty-reviewer", ⟨s,{r with reviewer := ""}⟩),
   ("author", ⟨s,{r with reviewer := "author"}⟩)]

def main : List String → IO UInt32 :=
  run "hosted-approval" (fun r : Case => hostedApproves r.subject r.review) bank
