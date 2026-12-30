import OmpKit.OracleSupport
import OmpKit.Spec.ReleaseReceipt

open Lean OmpKit OmpKit.OracleSupport

deriving instance FromJson, ToJson for ReleaseEvidence

private def bank : List (String × ReleaseEvidence) :=
  let r : ReleaseEvidence := ⟨"main", "main", "main", true, "v", "v", true, true, true⟩
  [("exact", r), ("swapped source", { r with installedSource := "later" }),
    ("wrong signed source", { r with signedSource := "later" }), ("unverified index", { r with signedIndexVerified := false }),
    ("wrong version", { r with installedVersion := "old" }), ("missing child", { r with pilotChildClosed := false }),
    ("missing pilot readback", { r with pilotChildReadBack := false }), ("missing comparison", { r with stockAndNeighborObserved := false })]

def main : List String → IO UInt32 := run "release-receipt" releaseReady bank
