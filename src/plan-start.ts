/**
 * PLANSTART1 (ompkit-1ra0d.252.2): startup expectation and validation for
 * project add.
 *
 * The expected started seats derive from the approved configuration (worker
 * count, profile, requested model) — never from observed roster counts or a
 * hardcoded census. The observed seats are validated against that expectation:
 * every seat carries the server contract's required program/model identity, the
 * set matches exactly (no hidden or missing seat), and an empty observation
 * for an expected live set stays UNKNOWN, never admitted.
 *
 * Pure predicates: no minting, no turn-on, no writes, no sends.
 */

/** Bumped when the startup validation computation changes. */
export const PLAN_STARTUP_VALIDATOR_VERSION = 1;

/** One seat the approved configuration expects to start. Names are minted, so the expectation carries roles, not names. */
export type ExpectedStartupSeat = {
	role: "director" | "worker";
	/** Agent Mail program identity every seat is minted with. */
	program: string;
	/** Approved seat model: the requested pin, else the profile default. */
	model: string;
};

/** One seat the startup actually produced. */
export type ObservedStartupSeat = {
	name: string;
	program: string;
	model: string;
};

/**
 * Derive the expected started seats from the approved configuration: one
 * director plus `workers` workers, every seat on program "omp" with the
 * requested model pin or the `omp-profile:<profile>` default.
 */
export function expectedStartupSeats(config: { workers: number; profile: string; model?: string }): ExpectedStartupSeat[] {
	const profile = config.profile.trim();
	const model = config.model?.trim() || `omp-profile:${profile}`;
	return [
		{ role: "director", program: "omp", model },
		...Array.from({ length: config.workers }, (): ExpectedStartupSeat => ({ role: "worker", program: "omp", model })),
	];
}

export type PlanStartupCheck =
	| { ok: true }
	| { ok: false; code: "PLAN_STARTUP_UNKNOWN" | "PLAN_STARTUP_MISMATCH"; detail: string; remediation: string };

/**
 * Validate observed started seats against the approved-configuration
 * expectation. Missing, mismatched, or empty-for-an-expected-live-set
 * evidence stays UNKNOWN or mismatched — never admitted.
 */
export function validatePlanStartup(input: {
	observed: ObservedStartupSeat[];
	expected: ExpectedStartupSeat[];
	/** Minted names the observed set must come from; an unlisted name is a hidden seat. */
	allowedNames?: readonly string[];
}): PlanStartupCheck {
	const { observed, expected } = input;
	const refuse = (code: "PLAN_STARTUP_UNKNOWN" | "PLAN_STARTUP_MISMATCH", detail: string): PlanStartupCheck => ({
		ok: false,
		code,
		detail,
		remediation: "Repair the startup evidence (minted identities, turn-on rows, or the approved configuration), then retry; nothing further starts.",
	});
	if (observed.length === 0 && expected.length > 0) {
		return refuse("PLAN_STARTUP_UNKNOWN", "no started seats observed for an expected live set; startup is UNKNOWN, not admitted");
	}
	if (observed.length !== expected.length) {
		return refuse(
			"PLAN_STARTUP_MISMATCH",
			`started seat count ${observed.length} does not match the approved ${expected.length}; a seat is hidden or missing`,
		);
	}
	const seen = new Set<string>();
	for (let index = 0; index < observed.length; index++) {
		const seat = observed[index]!;
		if (seat.name.trim() === "") return refuse("PLAN_STARTUP_UNKNOWN", `started seat ${index} has no name; startup is UNKNOWN, not admitted`);
		if (seat.program.trim() === "") {
			return refuse("PLAN_STARTUP_UNKNOWN", `started seat ${seat.name || index} is missing required field program; startup is UNKNOWN, not admitted`);
		}
		if (seat.model.trim() === "") {
			return refuse("PLAN_STARTUP_UNKNOWN", `started seat ${seat.name || index} is missing required field model; startup is UNKNOWN, not admitted`);
		}
		if (seen.has(seat.name)) return refuse("PLAN_STARTUP_MISMATCH", `started seat ${seat.name} is duplicated; a mint repeated a name`);
		seen.add(seat.name);
		if (input.allowedNames !== undefined && !input.allowedNames.includes(seat.name)) {
			return refuse("PLAN_STARTUP_MISMATCH", `started seat ${seat.name} is hidden: it was never minted for this project`);
		}
		const want = expected[index]!;
		if (seat.program !== want.program || seat.model !== want.model) {
			return refuse(
				"PLAN_STARTUP_MISMATCH",
				`started seat ${seat.name} carries ${seat.program}/${seat.model} but the approved configuration expects ${want.program}/${want.model}`,
			);
		}
	}
	return { ok: true };
}
