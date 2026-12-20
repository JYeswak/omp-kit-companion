import { expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import {
	ANNUS_PINNED_SOURCE,
	type AnnusCommandResult,
	type AnnusCommandRunner,
} from "../../src/annus-local-build.ts";
import { sha256Hex, decodePng, type AnnusViewport } from "../../src/annus-parity-compare.ts";
import type { SiteReproStageContract } from "../../src/site-repro.ts";
import {
	AnnusWave1Refusal,
	runAnnusWave1Pipeline,
	type AnnusWave1PipelineOptions,
} from "../../src/annus-wave1-integration.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

const ENTRY_HTML =
	"<!doctype html><html><head><meta charset=utf-8><title>annus wave1</title></head>" +
	"<body><main>composed local annus pipeline</main></body></html>\n";

const PNG_SIGNATURE = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
const BASE_RGB: readonly [number, number, number] = [18, 52, 86];

function crc32(bytes: Uint8Array): number {
	let crc = 0xffffffff;
	for (const byte of bytes) {
		crc ^= byte;
		for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
	}
	return (crc ^ 0xffffffff) >>> 0;
}

function concatBytes(...parts: Uint8Array[]): Uint8Array {
	const total = parts.reduce((sum, part) => sum + part.length, 0);
	const out = new Uint8Array(total);
	let offset = 0;
	for (const part of parts) {
		out.set(part, offset);
		offset += part.length;
	}
	return out;
}

function be32(value: number): Uint8Array {
	return new Uint8Array([(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff]);
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
	const typeBytes = new TextEncoder().encode(type);
	const body = concatBytes(typeBytes, data);
	return concatBytes(be32(data.length), body, be32(crc32(body)));
}

/** Deterministic RGB PNG fixture; one optional pixel can differ from the base color. */
function pngFixture(
	width: number,
	height: number,
	changedPixel?: { x: number; y: number; rgb: readonly [number, number, number] },
): Uint8Array {
	const stride = width * 3;
	const raw = new Uint8Array((stride + 1) * height);
	for (let y = 0; y < height; y++) {
		const row = y * (stride + 1);
		raw[row] = 0;
		for (let x = 0; x < width; x++) {
			const offset = row + 1 + x * 3;
			const rgb = changedPixel && changedPixel.x === x && changedPixel.y === y ? changedPixel.rgb : BASE_RGB;
			raw[offset] = rgb[0];
			raw[offset + 1] = rgb[1];
			raw[offset + 2] = rgb[2];
		}
	}
	const ihdr = concatBytes(be32(width), be32(height), new Uint8Array([8, 2, 0, 0, 0]));
	return concatBytes(
		PNG_SIGNATURE,
		pngChunk("IHDR", ihdr),
		pngChunk("IDAT", new Uint8Array(deflateSync(raw))),
		pngChunk("IEND", new Uint8Array()),
	);
}

function viewportSize(viewport: AnnusViewport): { width: number; height: number } {
	const [width, height] = viewport.split("x").map(Number);
	return { width, height };
}

function viewportFixtures(): Record<AnnusViewport, Uint8Array> {
	const viewports = {} as Record<AnnusViewport, Uint8Array>;
	for (const viewport of ["390x844", "1440x900"] as const) {
		const { width, height } = viewportSize(viewport);
		viewports[viewport] = pngFixture(width, height);
	}
	return viewports;
}

function writeStaticTree(outDir: string): void {
	mkdirSync(join(outDir, "assets"), { recursive: true });
	writeFileSync(join(outDir, "index.html"), ENTRY_HTML);
	writeFileSync(join(outDir, "assets", "app.js"), "console.log('annus wave1');\n");
}

function fixtureCommands(): AnnusCommandRunner {
	return (argv, options) => {
		if (argv[0] === "bun" && argv[1] === "install") return { rc: 0 };
		if (argv[0] === "bun" && argv[1] === "run" && argv[2] === "build") {
			writeStaticTree(join(options.cwd, "out"));
			return { rc: 0 };
		}
		return { rc: 1, stderr: `unexpected command: ${argv.join(" ")}` } satisfies AnnusCommandResult;
	};
}

function fixtureOptions(
	root: string,
	overrides: Partial<AnnusWave1PipelineOptions> = {},
): AnnusWave1PipelineOptions {
	const sourceDir = join(root, "source");
	const distDir = join(root, "dist");
	mkdirSync(sourceDir, { recursive: true });
	const viewports = viewportFixtures();
	return {
		site: "annus",
		sourceDir,
		sourceCommit: ANNUS_PINNED_SOURCE,
		distDir,
		runCommand: fixtureCommands(),
		referenceBytes: new Uint8Array(Buffer.from(ENTRY_HTML)),
		candidateViewports: viewports,
		referenceViewports: viewports,
		...overrides,
	};
}

async function refusalOf(run: () => Promise<unknown>): Promise<AnnusWave1Refusal> {
	try {
		await run();
	} catch (error) {
		expect(error).toBeInstanceOf(AnnusWave1Refusal);
		if (!(error instanceof AnnusWave1Refusal)) throw new Error("expected AnnusWave1Refusal");
		return error;
	}
	throw new Error("expected AnnusWave1Refusal");
}

test("annus-wave1-composed-assertion composes the real build, serve, parity compare and site-repro CLI stages", async () => {
	const scratch = ownedTmp("annus-wave1-composed");
	try {
		const receipt = await runAnnusWave1Pipeline(fixtureOptions(scratch.path));
		expect(receipt.schema).toBe("annus-wave1-integration.v1");
		expect(receipt.site).toBe("annus");
		expect(receipt.mode).toBe("local");
		expect(receipt.stages.map((stage) => stage.stage)).toEqual(["build", "serve", "parity-compare"]);
		expect(receipt.stages.every((stage) => stage.ok && stage.mode === "local")).toBe(true);
		expect(receipt.built.sourceCommit).toBe(ANNUS_PINNED_SOURCE);
		expect(receipt.built.files).toEqual(["assets/app.js", "index.html"]);
		expect(readFileSync(receipt.built.entry, "utf8")).toBe(ENTRY_HTML);
		expect(receipt.served.sha256).toBe(sha256Hex(new Uint8Array(Buffer.from(ENTRY_HTML))));
		expect(receipt.parity.sha256.equal).toBe(true);
		expect(receipt.siteRepro.mode).toBe("local");
		expect(receipt.siteRepro.receipt).not.toBeNull();
	} finally {
		scratch.cleanup();
	}
}, fixtureDeadlineS(15) * 1000);

test("COMPOSED_STAGE_SKIPPED: a composed run skipping build, serve or parity-compare refuses at the composition export", async () => {
	const scratch = ownedTmp("annus-wave1-stage-skip");
	try {
		// The candidate suite stays green: the fully composed run still passes.
		const control = await runAnnusWave1Pipeline(fixtureOptions(join(scratch.path, "control")));
		expect(control.stages.every((stage) => stage.ok)).toBe(true);

		const skipped: readonly SiteReproStageContract[] = [
			(context) => ({ stage: "build", mode: context.mode, ok: true }),
			(context) => ({ stage: "serve", mode: context.mode, ok: true }),
			(context) => ({ stage: "parity-compare", mode: context.mode, ok: true }),
		];
		for (const stage of ["build", "serve", "parity-compare"] as const) {
			const skip: SiteReproStageContract = skipped[["build", "serve", "parity-compare"].indexOf(stage)]!;
			const refusal = await refusalOf(() =>
				runAnnusWave1Pipeline(fixtureOptions(join(scratch.path, `skip-${stage}`), { stages: { [stage]: skip } })),
			);
			expect(refusal.code).toBe("COMPOSED_STAGE_SKIPPED");
			expect(refusal.message).toContain("COMPOSED_STAGE_SKIPPED");
		}
	} finally {
		scratch.cleanup();
	}
}, fixtureDeadlineS(15) * 1000);

test("annus-wave1-parity-assertion proves composed served bytes match built bytes and the pinned reference at 390x844 and 1440x900", async () => {
	const scratch = ownedTmp("annus-wave1-parity");
	try {
		const options = fixtureOptions(scratch.path);
		const receipt = await runAnnusWave1Pipeline(options);
		const builtEntry = new Uint8Array(readFileSync(receipt.built.entry));
		const builtSha = sha256Hex(builtEntry);
		expect(receipt.served.bytes).toBe(builtEntry.length);
		expect(receipt.served.sha256).toBe(builtSha);
		expect(receipt.parity.sha256.candidate).toBe(builtSha);
		expect(receipt.parity.sha256.reference).toBe(builtSha);
		expect(sha256Hex(options.referenceBytes)).toBe(builtSha);
		for (const viewport of ["390x844", "1440x900"] as const) {
			const { width, height } = viewportSize(viewport);
			const comparison = receipt.parity.viewports[viewport];
			expect(comparison.viewport).toBe(viewport);
			expect(comparison.width).toBe(width);
			expect(comparison.height).toBe(height);
			expect(comparison.pixelsEqual).toBe(true);
			expect(comparison.candidateDecodedSha256).toBe(comparison.referenceDecodedSha256);
			const candidate = decodePng(options.candidateViewports[viewport]);
			const reference = decodePng(options.referenceViewports[viewport]);
			expect(candidate.width).toBe(width);
			expect(candidate.height).toBe(height);
			expect(Buffer.from(candidate.pixels).equals(Buffer.from(reference.pixels))).toBe(true);
		}
	} finally {
		scratch.cleanup();
	}
}, fixtureDeadlineS(15) * 1000);

test("COMPOSED_PARITY_MISMATCH: composed served bytes differing from the pinned reference at either viewport refuse at the composition export", async () => {
	const scratch = ownedTmp("annus-wave1-parity-mismatch");
	try {
		// The candidate suite stays green: the matching reference and viewports pass.
		const control = await runAnnusWave1Pipeline(fixtureOptions(join(scratch.path, "control")));
		expect(control.parity.sha256.equal).toBe(true);

		const referenceBytes = new Uint8Array(Buffer.from(ENTRY_HTML));
		referenceBytes[referenceBytes.length - 2] ^= 1;
		const byteRefusal = await refusalOf(() =>
			runAnnusWave1Pipeline(fixtureOptions(join(scratch.path, "bytes"), { referenceBytes })),
		);
		expect(byteRefusal.code).toBe("COMPOSED_PARITY_MISMATCH");
		expect(byteRefusal.message).toContain("COMPOSED_PARITY_MISMATCH");

		for (const viewport of ["390x844", "1440x900"] as const) {
			const { width, height } = viewportSize(viewport);
			const candidateViewports = { ...viewportFixtures() };
			candidateViewports[viewport] = pngFixture(width, height, {
				x: width - 1,
				y: height - 1,
				rgb: [18, 52, 87],
			});
			const pixelRefusal = await refusalOf(() =>
				runAnnusWave1Pipeline(
					fixtureOptions(join(scratch.path, `pixels-${viewport}`), { candidateViewports }),
				),
			);
			expect(pixelRefusal.code).toBe("COMPOSED_PARITY_MISMATCH");
			expect(pixelRefusal.message).toContain("COMPOSED_PARITY_MISMATCH");
		}
	} finally {
		scratch.cleanup();
	}
}, fixtureDeadlineS(15) * 1000);
