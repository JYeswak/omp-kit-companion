/-! AUTOLEAN1: a published omp-kit release is admitted for automatic install exactly when
all six admission facts hold: the tag matches the version, the version is strictly newer,
the platform target is supported, the index/archive tuple verifies, the attestation bundle
is a regular file, and index and archive share one directory. Each false fact refuses with
its own named reason. -/
namespace Rule

structure Facts where
  tagMatchesVersion : Bool
  versionNewer : Bool
  platformSupported : Bool
  tupleVerified : Bool
  attestationBundleRegular : Bool
  sameDirectory : Bool

/-- Admission result as the driver prints it: "ALLOW" or the refusal reason. -/
def admission (f : Facts) : String :=
  if !f.tagMatchesVersion then "AUTO_UPDATE_TAG_MISMATCH"
  else if !f.versionNewer then "AUTO_UPDATE_VERSION_NOT_NEWER"
  else if !f.platformSupported then "AUTO_UPDATE_PLATFORM_UNSUPPORTED"
  else if !f.tupleVerified then "AUTO_UPDATE_TUPLE_UNVERIFIED"
  else if !f.attestationBundleRegular then "AUTO_UPDATE_ATTESTATION_BUNDLE_MISSING"
  else if !f.sameDirectory then "AUTO_UPDATE_INDEX_ARCHIVE_DIR_MISMATCH"
  else "ALLOW"

/-- The claim, for every input: allowed exactly when all six facts are true. -/
theorem allow_iff_all_true (f : Facts) :
    admission f = "ALLOW" ↔
      f.tagMatchesVersion = true ∧ f.versionNewer = true ∧ f.platformSupported = true ∧
      f.tupleVerified = true ∧ f.attestationBundleRegular = true ∧ f.sameDirectory = true := by
  cases f with
  | mk tag newer platform tuple attest same =>
    cases tag <;> cases newer <;> cases platform <;> cases tuple <;> cases attest <;> cases same <;> simp [admission]

def allTrue : Facts :=
  { tagMatchesVersion := true, versionNewer := true, platformSupported := true,
    tupleVerified := true, attestationBundleRegular := true, sameDirectory := true }

/-- Each single false fact refuses with its named reason. -/
theorem tag_mismatch_refuses :
    admission { allTrue with tagMatchesVersion := false } = "AUTO_UPDATE_TAG_MISMATCH" := by simp [admission, allTrue]

theorem version_not_newer_refuses :
    admission { allTrue with versionNewer := false } = "AUTO_UPDATE_VERSION_NOT_NEWER" := by simp [admission, allTrue]

theorem platform_unsupported_refuses :
    admission { allTrue with platformSupported := false } = "AUTO_UPDATE_PLATFORM_UNSUPPORTED" := by simp [admission, allTrue]

theorem tuple_unverified_refuses :
    admission { allTrue with tupleVerified := false } = "AUTO_UPDATE_TUPLE_UNVERIFIED" := by simp [admission, allTrue]

theorem attestation_missing_refuses :
    admission { allTrue with attestationBundleRegular := false } = "AUTO_UPDATE_ATTESTATION_BUNDLE_MISSING" := by simp [admission, allTrue]

theorem different_directory_refuses :
    admission { allTrue with sameDirectory := false } = "AUTO_UPDATE_INDEX_ARCHIVE_DIR_MISMATCH" := by simp [admission, allTrue]

def bit (n i : Nat) : Char := if (n / 2 ^ i) % 2 = 1 then '1' else '0'

/-- All 2^6 fact combinations, bits ordered tag,newer,platform,tuple,attestation,same. -/
def cases : List String :=
  (List.range 64).map fun n =>
    String.mk [bit n 5, bit n 4, bit n 3, bit n 2, bit n 1, bit n 0]

/-- One six-bit case line to the gate answer the driver prints. -/
def show? (line : String) : Option String :=
  match line.toList with
  | [a, b, c, d, e, g] =>
    some (admission
      { tagMatchesVersion := a == '1',
        versionNewer := b == '1',
        platformSupported := c == '1',
        tupleVerified := d == '1',
        attestationBundleRegular := e == '1',
        sameDirectory := g == '1' })
  | _ => none

end Rule
