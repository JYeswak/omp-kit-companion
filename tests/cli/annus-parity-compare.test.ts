import { describe, expect, test } from "bun:test";
import { deflateSync } from "node:zlib";
import {
	ANNUS_VIEWPORTS,
	AnnusParityRefusal,
	compareAnnusParity,
	compareDecodedPixels,
	decodePng,
	sha256Hex,
	type AnnusViewport,
} from "../../src/annus-parity-compare.ts";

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

/** A deterministic RGB PNG fixture; one optional pixel can differ from the base color. */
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

function fixtures(): {
	referenceBytes: Uint8Array;
	candidateBytes: Uint8Array;
	referenceViewports: Record<AnnusViewport, Uint8Array>;
	candidateViewports: Record<AnnusViewport, Uint8Array>;
} {
	const referenceViewports = {} as Record<AnnusViewport, Uint8Array>;
	for (const viewport of ANNUS_VIEWPORTS) {
		const { width, height } = viewportSize(viewport);
		referenceViewports[viewport] = pngFixture(width, height);
	}
	return {
		referenceBytes: new Uint8Array(Buffer.from("<html><body>annus fixture</body></html>")),
		candidateBytes: new Uint8Array(Buffer.from("<html><body>annus fixture</body></html>")),
		referenceViewports,
		candidateViewports: { ...referenceViewports },
	};
}

function refusalCode(run: () => unknown): string {
	try {
		run();
	} catch (error) {
		expect(error).toBeInstanceOf(AnnusParityRefusal);
		return (error as AnnusParityRefusal).code;
	}
	throw new Error("expected AnnusParityRefusal");
}

describe("annus parity compare", () => {
	test("annus-sha256-assertion: candidate and pinned reference build bytes share a sha256", () => {
		const input = fixtures();
		const receipt = compareAnnusParity(input);
		expect(receipt.sha256.equal).toBe(true);
		expect(receipt.sha256.candidate).toBe(sha256Hex(input.candidateBytes));
		expect(receipt.sha256.reference).toBe(sha256Hex(input.referenceBytes));
		expect(receipt.sha256.candidate).toBe(receipt.sha256.reference);
		expect(receipt.sha256.candidate).toHaveLength(64);
	});

	test("REFERENCE_BYTE_DIFFERENCE: one changed reference byte is refused at the compare export", () => {
		const input = fixtures();
		const referenceBytes = new Uint8Array(input.referenceBytes);
		referenceBytes[referenceBytes.length - 1] ^= 1;
		const code = refusalCode(() => compareAnnusParity({ ...input, referenceBytes }));
		expect(code).toBe("REFERENCE_BYTE_DIFFERENCE");
	});

	test("annus-pixel-assertion: decoded pixels match at 390x844 and 1440x900", () => {
		const input = fixtures();
		const receipt = compareAnnusParity(input);
		expect(ANNUS_VIEWPORTS).toEqual(["390x844", "1440x900"]);
		for (const viewport of ANNUS_VIEWPORTS) {
			const { width, height } = viewportSize(viewport);
			const decoded = decodePng(input.referenceViewports[viewport]);
			expect(decoded.width).toBe(width);
			expect(decoded.height).toBe(height);
			expect(decoded.pixels).toHaveLength(width * height * 3);
			const result = compareDecodedPixels(viewport, input.candidateViewports[viewport], input.referenceViewports[viewport]);
			expect(result).toEqual({
				viewport,
				width,
				height,
				candidateDecodedSha256: result.candidateDecodedSha256,
				referenceDecodedSha256: result.referenceDecodedSha256,
				pixelsEqual: true,
			});
			expect(result.candidateDecodedSha256).toBe(result.referenceDecodedSha256);
			expect(receipt.viewports[viewport].pixelsEqual).toBe(true);
			expect(receipt.viewports[viewport].width).toBe(width);
			expect(receipt.viewports[viewport].height).toBe(height);
			expect(receipt.viewports[viewport].pixelsEqual).toBe(true);
		}
	});

	test("DECODED_PIXEL_DIFFERENCE: one changed pixel at 390x844 or 1440x900 is refused at the compare export", () => {
		for (const viewport of ANNUS_VIEWPORTS) {
			const input = fixtures();
			const { width, height } = viewportSize(viewport);
			const candidateViewports = { ...input.candidateViewports };
			candidateViewports[viewport] = pngFixture(width, height, {
				x: width - 1,
				y: height - 1,
				rgb: [18, 52, 87],
			});
			const code = refusalCode(() => compareAnnusParity({ ...input, candidateViewports }));
			expect(code).toBe("DECODED_PIXEL_DIFFERENCE");
			const direct = refusalCode(() =>
				compareDecodedPixels(viewport, candidateViewports[viewport], input.referenceViewports[viewport]),
			);
			expect(direct).toBe("DECODED_PIXEL_DIFFERENCE");
		}
	});
});
