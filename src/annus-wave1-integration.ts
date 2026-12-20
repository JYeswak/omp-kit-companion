/**
 * annus-wave1-integration (ompkit-ldla75.5): compose the real local Annus
 * build, loopback serve, parity compare and site-repro CLI stages into one
 * local pipeline run.
 *
 * The run is local only: it builds the pinned Annus source, serves the built
 * dist on loopback, fetches the served entry bytes, compares them with the
 * pinned reference bytes and decoded pixels at 390x844 and 1440x900, and
 * dispatches through the site-repro CLI.
 *
 * Two named domain refusals:
 * - COMPOSED_STAGE_SKIPPED: a composed run that does not execute every
 *   required stage (missing stage receipt or missing stage evidence).
 * - COMPOSED_PARITY_MISMATCH: composed served bytes differ from the pinned
 *   reference at either viewport.
 *
 * No cloud upload, deployed revision or installed-production claim is made.
 */
import { readFileSync } from "node:fs";
import {
	AnnusBuildRefusal,
	buildAnnusLocal,
	type AnnusCommandRunner,
	type AnnusLocalBuildResult,
} from "./annus-local-build.ts";
import {
	AnnusServeRefusal,
	assertAnnusServedMatchesDist,
	fetchAnnusServedEntry,
	readAnnusDistEntry,
	serveAnnusLocalDist,
} from "./annus-local-serve.ts";
import {
	ANNUS_VIEWPORTS,
	AnnusParityRefusal,
	compareAnnusParity,
	sha256Hex,
	type AnnusParityReceipt,
	type AnnusViewport,
} from "./annus-parity-compare.ts";
import {
	SITE_REPRO_STAGES,
	siteReproCommand,
	type SiteReproStageContract,
	type SiteReproStageReceipt,
	type SiteReproStages,
} from "./site-repro.ts";
import type { CliResult, ParsedCommand } from "./cli.ts";

export type AnnusWave1RefusalCode = "COMPOSED_STAGE_SKIPPED" | "COMPOSED_PARITY_MISMATCH";

export class AnnusWave1Refusal extends Error {
	readonly code: AnnusWave1RefusalCode;

	constructor(code: AnnusWave1RefusalCode, message: string) {
		super(`${code}: ${message}`);
		this.name = "AnnusWave1Refusal";
		this.code = code;
	}
}

export interface AnnusWave1PipelineOptions {
	/** Site name passed to the site-repro dispatcher. Defaults to `annus`. */
	readonly site?: string;
	/** Local Annus source tree (checkout or export) at the pinned revision. */
	readonly sourceDir: string;
	/** The source revision to build. Omit to read the checkout's current git HEAD. */
	readonly sourceCommit?: string;
	/** Directory that receives the local static build output. */
	readonly distDir: string;
	/** Injectable command runner for the build stage; production uses kitlib runSync. */
	readonly runCommand?: AnnusCommandRunner;
	/** Pinned reference bytes the composed served entry must match. */
	readonly referenceBytes: Uint8Array;
	/** Candidate viewport PNG bytes (390x844 and 1440x900). */
	readonly candidateViewports: Record<AnnusViewport, Uint8Array>;
	/** Pinned reference viewport PNG bytes (390x844 and 1440x900). */
	readonly referenceViewports: Record<AnnusViewport, Uint8Array>;
	/** Stage overrides for fixture or planted-negative wiring; omitted stages run the real contracts. */
	readonly stages?: Partial<SiteReproStages>;
}

export interface AnnusWave1ServedReceipt {
	readonly bytes: number;
	readonly sha256: string;
}

export interface AnnusWave1PipelineReceipt {
	readonly schema: "annus-wave1-integration.v1";
	readonly site: string;
	readonly mode: "local";
	readonly built: AnnusLocalBuildResult;
	readonly served: AnnusWave1ServedReceipt;
	readonly parity: AnnusParityReceipt;
	readonly stages: readonly SiteReproStageReceipt[];
	readonly siteRepro: CliResult["data"];
}

interface ComposedEvidence {
	build: AnnusLocalBuildResult | null;
	served: AnnusWave1ServedReceipt | null;
	servedBytes: Uint8Array | null;
	parity: AnnusParityReceipt | null;
}

function pipelineRequest(site: string): ParsedCommand {
	return {
		command: { name: "repro" } as ParsedCommand["command"],
		flags: new Map<string, string | true>([["--mode", "local"]]),
		argument: site,
		json: true,
		robot: false,
	};
}

function stageReceipts(result: CliResult): readonly SiteReproStageReceipt[] {
	const stages = result.data.stages;
	return Array.isArray(stages) ? (stages as readonly SiteReproStageReceipt[]) : [];
}

function assertComposedStages(receipts: readonly SiteReproStageReceipt[]): void {
	const byStage = new Map<string, SiteReproStageReceipt>();
	for (const receipt of receipts) if (!byStage.has(receipt.stage)) byStage.set(receipt.stage, receipt);
	for (const stage of SITE_REPRO_STAGES) {
		const receipt = byStage.get(stage);
		if (!receipt) {
			throw new AnnusWave1Refusal("COMPOSED_STAGE_SKIPPED",
				`composed run skipped stage ${stage}: no stage receipt was executed`);
		}
		if (!receipt.ok) {
			throw new AnnusWave1Refusal("COMPOSED_STAGE_SKIPPED",
				`composed run skipped stage ${stage}: receipt is not ok${receipt.code ? ` (${receipt.code})` : ""}`);
		}
		if (receipt.mode !== "local") {
			throw new AnnusWave1Refusal("COMPOSED_STAGE_SKIPPED",
				`composed run skipped stage ${stage}: receipt mode ${String(receipt.mode)} is not local`);
		}
	}
}

function assertComposedEvidence(evidence: ComposedEvidence): {
	readonly built: AnnusLocalBuildResult;
	readonly served: AnnusWave1ServedReceipt;
	readonly servedBytes: Uint8Array;
	readonly parity: AnnusParityReceipt;
} {
	const missing: string[] = [];
	if (!evidence.build) missing.push("build");
	if (!evidence.served || !evidence.servedBytes) missing.push("serve");
	if (!evidence.parity) missing.push("parity-compare");
	if (missing.length > 0 || !evidence.build || !evidence.served || !evidence.servedBytes || !evidence.parity) {
		throw new AnnusWave1Refusal("COMPOSED_STAGE_SKIPPED",
			`composed run skipped stage evidence for ${missing.join(", ")}`);
	}
	const built = evidence.build;
	const served = evidence.served;
	const servedBytes = evidence.servedBytes;
	const parity = evidence.parity;

	const builtEntry = new Uint8Array(readFileSync(built.entry));
	const builtSha = sha256Hex(builtEntry);
	const servedSha = sha256Hex(servedBytes);
	if (served.sha256 !== builtSha || servedSha !== builtSha || parity.sha256.candidate !== servedSha) {
		throw new AnnusWave1Refusal("COMPOSED_PARITY_MISMATCH",
			`composed served sha256 ${servedSha} does not reproduce built entry sha256 ${builtSha}`);
	}
	if (parity.sha256.candidate !== parity.sha256.reference) {
		throw new AnnusWave1Refusal("COMPOSED_PARITY_MISMATCH",
			`composed served sha256 ${parity.sha256.candidate} differs from pinned reference sha256 ${parity.sha256.reference}`);
	}
	for (const viewport of ANNUS_VIEWPORTS) {
		const comparison = parity.viewports[viewport];
		if (!comparison || !comparison.pixelsEqual) {
			throw new AnnusWave1Refusal("COMPOSED_PARITY_MISMATCH",
				`composed served bytes differ from the pinned reference pixels at ${viewport}`);
		}
	}
	return { built, served, servedBytes, parity };
}

/** Compose the real local build, serve, parity-compare and site-repro CLI stages. */
export async function runAnnusWave1Pipeline(options: AnnusWave1PipelineOptions): Promise<AnnusWave1PipelineReceipt> {
	const site = options.site ?? "annus";
	const evidence: ComposedEvidence = { build: null, served: null, servedBytes: null, parity: null };

	const buildStage: SiteReproStageContract = (context) => {
		try {
			const built = buildAnnusLocal({
				sourceDir: options.sourceDir,
				sourceCommit: options.sourceCommit,
				distDir: options.distDir,
				runCommand: options.runCommand,
			});
			evidence.build = built;
			return {
				stage: "build",
				mode: context.mode,
				ok: true,
				detail: `built ${built.files.length} files at source ${built.sourceCommit}`,
			};
		} catch (error) {
			if (error instanceof AnnusBuildRefusal) {
				return { stage: "build", mode: context.mode, ok: false, code: error.code, detail: error.message };
			}
			throw error;
		}
	};

	const serveStage: SiteReproStageContract = async (context) => {
		const built = evidence.build;
		if (!built) {
			return {
				stage: "serve",
				mode: context.mode,
				ok: false,
				code: "COMPOSED_STAGE_SKIPPED",
				detail: "composed serve stage has no local build output to serve",
			};
		}
		const server = await serveAnnusLocalDist({ distDir: built.distDir });
		try {
			const served = await fetchAnnusServedEntry(server.url);
			const expected = readAnnusDistEntry(built.distDir);
			assertAnnusServedMatchesDist(served, expected);
			evidence.servedBytes = served.bytes;
			evidence.served = { bytes: expected.length, sha256: sha256Hex(served.bytes) };
			return {
				stage: "serve",
				mode: context.mode,
				ok: true,
				detail: `served ${expected.length} bytes from loopback ${server.url}`,
			};
		} catch (error) {
			if (error instanceof AnnusServeRefusal) {
				return {
					stage: "serve",
					mode: context.mode,
					ok: false,
					code: "COMPOSED_PARITY_MISMATCH",
					detail: `${error.code}: ${error.message}`,
				};
			}
			throw error;
		} finally {
			server.close();
		}
	};

	const parityCompareStage: SiteReproStageContract = (context) => {
		const built = evidence.build;
		const servedBytes = evidence.servedBytes;
		if (!built || !servedBytes) {
			return {
				stage: "parity-compare",
				mode: context.mode,
				ok: false,
				code: "COMPOSED_STAGE_SKIPPED",
				detail: "composed parity-compare stage has no composed served bytes",
			};
		}
		try {
			const parity = compareAnnusParity({
				candidateBytes: servedBytes,
				referenceBytes: options.referenceBytes,
				candidateViewports: options.candidateViewports,
				referenceViewports: options.referenceViewports,
			});
			evidence.parity = parity;
			return {
				stage: "parity-compare",
				mode: context.mode,
				ok: true,
				detail: `composed served bytes match pinned reference sha256 ${parity.sha256.reference} at ${ANNUS_VIEWPORTS.join(", ")}`,
			};
		} catch (error) {
			if (error instanceof AnnusParityRefusal) {
				return {
					stage: "parity-compare",
					mode: context.mode,
					ok: false,
					code: "COMPOSED_PARITY_MISMATCH",
					detail: `${error.code}: ${error.message}`,
				};
			}
			throw error;
		}
	};

	const stages: SiteReproStages = {
		build: options.stages?.build ?? buildStage,
		serve: options.stages?.serve ?? serveStage,
		"parity-compare": options.stages?.["parity-compare"] ?? parityCompareStage,
	};

	const result = await siteReproCommand(pipelineRequest(site), stages);
	const receipts = stageReceipts(result);
	const failure = receipts.find((receipt) => !receipt.ok) ?? null;
	if (failure?.code === "COMPOSED_PARITY_MISMATCH") {
		throw new AnnusWave1Refusal("COMPOSED_PARITY_MISMATCH",
			failure.detail ?? `composed site repro stage ${failure.stage} refused parity`);
	}
	if (result.code !== 0) {
		const detail = failure
			? `composed run stopped at stage ${failure.stage} with ${failure.code ?? "refusal"}: ${failure.detail ?? ""}`
			: `composed site repro exited ${result.code}: ${String(result.data.text ?? "")}`;
		throw new AnnusWave1Refusal("COMPOSED_STAGE_SKIPPED", detail);
	}

	assertComposedStages(receipts);
	const composed = assertComposedEvidence(evidence);
	const siteReproReceipt = result.data.receipt;
	if (siteReproReceipt === null || typeof siteReproReceipt !== "object") {
		throw new AnnusWave1Refusal("COMPOSED_STAGE_SKIPPED", "composed run returned no site-repro receipt");
	}
	return {
		schema: "annus-wave1-integration.v1",
		site,
		mode: "local",
		built: composed.built,
		served: composed.served,
		parity: composed.parity,
		stages: receipts,
		siteRepro: result.data,
	};
}
