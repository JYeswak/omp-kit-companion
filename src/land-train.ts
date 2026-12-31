// LANDTRAIN1 (ompkit-5xe9u): stack approved candidates onto the current tip, run one fresh gate for the stack,
// and on RED bisect to land the longest green prefix and send only the culprit back to rework.

export type LandTrainCandidate = {
	bead: string;
	sha: string;
	base: string;
	diffSha256: string;
};

export type LandTrainStack = { tip: string; shas: string[]; diffSha256: string[] };

export type LandTrainRecord = {
	trainId: string;
	position: number;
	outcome: "landed" | "rework" | "deferred";
	stackedSha?: string;
	landedSha?: string;
	reason?: string;
};

export type LandTrainDeps = {
	tip(): Promise<string>;
	stack(candidates: readonly LandTrainCandidate[], tip: string): Promise<LandTrainStack | { refused: string }>;
	gate(tip: string, candidates: readonly LandTrainCandidate[]): Promise<{ green: boolean; reason?: string }>;
	land(tip: string, candidates: readonly LandTrainCandidate[]): Promise<{ tip: string } | { refused: string }>;
	rework(candidate: LandTrainCandidate, reason: string): Promise<void> | void;
	record?(candidate: LandTrainCandidate, row: LandTrainRecord): Promise<void> | void;
};

export type LandTrainResult = {
	trainId: string;
	landed: Array<{ candidate: LandTrainCandidate; stackedSha: string; landedSha: string }>;
	reworked: Array<{ candidate: LandTrainCandidate; reason: string }>;
	deferred: LandTrainCandidate[];
	gates: number;
};

/** Run one train of at most `batchSize` (default 4) approved candidates. */
export async function runLandTrain(
	candidates: readonly LandTrainCandidate[],
	deps: LandTrainDeps,
	options: { batchSize?: number; trainId?: string } = {},
): Promise<LandTrainResult> {
	const batchSize = Math.max(1, Math.min(4, Math.floor(options.batchSize ?? 4)));
	const train = candidates.slice(0, batchSize);
	const trainId = options.trainId ?? `train-${Date.now().toString(36)}-${train.length}`;
	const position = new Map(candidates.map((candidate, index) => [candidate.bead, index + 1] as const));
	const result: LandTrainResult = { trainId, landed: [], reworked: [], deferred: [], gates: 0 };
	let currentTip = await deps.tip();
	const maxTipRetries = 3;

	const emit = async (candidate: LandTrainCandidate, row: Omit<LandTrainRecord, "trainId" | "position">): Promise<void> => {
		await deps.record?.(candidate, { trainId, position: position.get(candidate.bead) ?? 0, ...row });
	};

	const segment = async (slice: readonly LandTrainCandidate[], tipRetries = 0): Promise<"green" | "culprit"> => {
		const baseTip = currentTip;
		const stacked = await deps.stack(slice, baseTip);
		if ("refused" in stacked) throw new Error(`land train ${trainId}: stack refused: ${stacked.refused}`);
		if (stacked.shas.length !== slice.length || stacked.diffSha256.length !== slice.length) throw new Error(`land train ${trainId}: stack returned ${String(stacked.shas.length)} sha(s) for ${String(slice.length)} candidate(s)`);
		for (let index = 0; index < slice.length; index += 1)
			if (stacked.diffSha256[index] !== (slice[index] as LandTrainCandidate).diffSha256) throw new Error(`land train ${trainId}: stacked ${(slice[index] as LandTrainCandidate).bead} changed diff hash ${String(stacked.diffSha256[index])} != ${(slice[index] as LandTrainCandidate).diffSha256}`);
		const gate = await deps.gate(stacked.tip, slice);
		result.gates += 1;
		const movedTip = await deps.tip();
		if (movedTip !== baseTip) {
			if (tipRetries >= maxTipRetries) throw new Error(`land train ${trainId}: main moved from ${baseTip.slice(0, 12)} to ${movedTip.slice(0, 12)} during ${String(tipRetries + 1)} gate attempt(s); refusing stale stack`);
			currentTip = movedTip;
			return segment(slice, tipRetries + 1);
		}
		if (gate.green) {
			const published = await deps.land(stacked.tip, slice);
			if ("refused" in published) throw new Error(`land train ${trainId}: land refused: ${published.refused}`);
			currentTip = published.tip;
			for (let index = 0; index < slice.length; index += 1) {
				const candidate = slice[index] as LandTrainCandidate;
				const stackedSha = stacked.shas[index] as string;
				result.landed.push({ candidate, stackedSha, landedSha: published.tip });
				await emit(candidate, { outcome: "landed", stackedSha, landedSha: published.tip });
			}
			return "green";
		}
		if (slice.length === 1) {
			const candidate = slice[0] as LandTrainCandidate;
			const reason = gate.reason ?? `fresh gate RED on ${stacked.tip.slice(0, 12)}`;
			result.reworked.push({ candidate, reason });
			await deps.rework(candidate, reason);
			await emit(candidate, { outcome: "rework", stackedSha: stacked.shas[0] as string, reason });
			return "culprit";
		}
		const mid = Math.floor(slice.length / 2);
		const left = slice.slice(0, mid);
		const right = slice.slice(mid);
		const leftOutcome = await segment(left);
		if (leftOutcome === "culprit") {
			for (const candidate of right) {
				result.deferred.push(candidate);
				await emit(candidate, { outcome: "deferred", reason: `culprit found before position ${String(position.get(candidate.bead) ?? "?")}; next train` });
			}
			return "culprit";
		}
		return segment(right);
	};

	if (train.length > 0) await segment(train);
	for (const candidate of candidates.slice(batchSize)) {
		result.deferred.push(candidate);
		await emit(candidate, { outcome: "deferred", reason: "over the train batch size; next train" });
	}
	return result;
}
