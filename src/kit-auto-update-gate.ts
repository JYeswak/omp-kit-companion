/**
 * AUTOLEAN1: pure admission policy for installing a newly published omp-kit release.
 * No filesystem, clock, or environment access; the caller observes facts, this decides.
 * Every false fact refuses with a stable named reason, and all six true facts are required.
 */
export const AUTO_UPDATE_REFUSAL_REASONS = {
	tagMatchesVersion: "AUTO_UPDATE_TAG_MISMATCH",
	versionNewer: "AUTO_UPDATE_VERSION_NOT_NEWER",
	platformSupported: "AUTO_UPDATE_PLATFORM_UNSUPPORTED",
	tupleVerified: "AUTO_UPDATE_TUPLE_UNVERIFIED",
	attestationBundleRegular: "AUTO_UPDATE_ATTESTATION_BUNDLE_MISSING",
	sameDirectory: "AUTO_UPDATE_INDEX_ARCHIVE_DIR_MISMATCH",
} as const;

export type AutoUpdateFactName = keyof typeof AUTO_UPDATE_REFUSAL_REASONS;
export type AutoUpdateRefusalReason = (typeof AUTO_UPDATE_REFUSAL_REASONS)[AutoUpdateFactName];

export type AutoUpdateFacts = Readonly<Record<AutoUpdateFactName, boolean>>;
export type AutoUpdateAdmission = Readonly<{ allowed: boolean; reason: string | null }>;

const FACT_ORDER: readonly AutoUpdateFactName[] = [
	"tagMatchesVersion", "versionNewer", "platformSupported", "tupleVerified", "attestationBundleRegular", "sameDirectory",
];

/** Admit exactly when every policy fact holds; otherwise name the first false fact in stable order. */
export function autoUpdateAdmission(facts: AutoUpdateFacts): AutoUpdateAdmission {
	for (const fact of FACT_ORDER)
		if (!facts[fact]) return { allowed: false, reason: AUTO_UPDATE_REFUSAL_REASONS[fact] };
	return { allowed: true, reason: null };
}
