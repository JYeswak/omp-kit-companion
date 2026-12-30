namespace OmpKit

inductive ReviewerKind where
  | person | bot | app | unknown
  deriving DecidableEq, Repr

structure HostedSubject where
  head : String
  /-- Every commit author and committer and the pull-request author were read completely. -/
  authorsComplete : Bool
  authors : List String
  deriving DecidableEq, Repr

structure HostedReview where
  reviewer : String
  kind : ReviewerKind
  hasAuthority : Bool
  approved : Bool
  dismissed : Bool
  commit : String
  deriving DecidableEq, Repr

/-- Normalized independently read facts, not a claim about provider reads or identity resolution. -/
def hostedApproves (s : HostedSubject) (r : HostedReview) : Bool :=
  s.authorsComplete && r.approved && !r.dismissed && r.commit == s.head &&
    r.hasAuthority && r.kind == .person && r.reviewer != "" && !s.authors.contains r.reviewer

theorem hosted_approval_iff (s : HostedSubject) (r : HostedReview) :
    hostedApproves s r = true ↔
      s.authorsComplete = true ∧ r.approved = true ∧ r.dismissed = false ∧ r.commit = s.head ∧
        r.hasAuthority = true ∧ r.kind = .person ∧ r.reviewer ≠ "" ∧ r.reviewer ∉ s.authors := by
  simp [hostedApproves, Bool.and_eq_true, and_assoc]

theorem author_never_approves_hosted (s : HostedSubject) (r : HostedReview)
    (h : r.reviewer ∈ s.authors) : hostedApproves s r = false := by
  simp [hostedApproves, h]

theorem hosted_approval_iff_witness :
    hostedApproves ⟨"head", true, ["author"]⟩ ⟨"reviewer", .person, true, true, false, "head"⟩ = true ∧
      hostedApproves ⟨"head", true, ["author"]⟩ ⟨"author", .person, true, true, false, "head"⟩ = false ∧
      hostedApproves ⟨"head", true, ["author"]⟩ ⟨"actions", .bot, true, true, false, "head"⟩ = false ∧
      hostedApproves ⟨"head", true, ["author"]⟩ ⟨"actions", .app, true, true, false, "head"⟩ = false := by
  decide

end OmpKit
