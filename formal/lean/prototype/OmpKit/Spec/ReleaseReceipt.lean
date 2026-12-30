namespace OmpKit

/-- R1-RELEASE spec-first: the joined reducer is absent at the pin. `src/verify.ts:2311-2424`
owns native readback; booleans here come from verified release-index and actual probes, never
from a claimed version. This does not prove cut, signatures, install, two-host byte equality,
independence, or the immediate native pilot-child readback. Those are separate producer and operational gates. -/
structure ReleaseEvidence where
  integrationSource : String
  signedSource : String
  installedSource : String
  signedIndexVerified : Bool
  requestedVersion : String
  installedVersion : String
  pilotChildClosed : Bool
  pilotChildReadBack : Bool
  stockAndNeighborObserved : Bool
  deriving DecidableEq, Repr

def releaseReady (r : ReleaseEvidence) : Bool :=
  r.signedIndexVerified && r.signedSource == r.integrationSource && r.installedSource == r.integrationSource &&
    r.installedVersion == r.requestedVersion && r.pilotChildClosed && r.pilotChildReadBack && r.stockAndNeighborObserved

theorem release_receipt_requires_same_source_and_live_join (r : ReleaseEvidence) :
    releaseReady r = true ↔
      r.signedIndexVerified = true ∧ r.signedSource = r.integrationSource ∧ r.installedSource = r.integrationSource ∧
      r.installedVersion = r.requestedVersion ∧ r.pilotChildClosed = true ∧ r.pilotChildReadBack = true ∧ r.stockAndNeighborObserved = true := by
  simp [releaseReady, Bool.and_eq_true, and_assoc]

theorem release_receipt_requires_same_source_and_live_join_witness :
    releaseReady ⟨"main", "main", "main", true, "v", "v", true, true, true⟩ = true := rfl

end OmpKit
