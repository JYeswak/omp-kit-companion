/**
 * Annus Wave 1 parity compare: sha256 of the local build bytes against the pinned
 * reference bytes, plus decoded pixel equality at 390x844 and 1440x900. All inputs
 * are supplied bytes/fixtures; this module makes no build, serve, cloud, deployed
 * revision, or installed-production claim.
 */
import { createHash } from "node:crypto";
import { inflateSync } from "node:zlib";

export const ANNUS_VIEWPORTS = ["390x844", "1440x900"] as const;
export type AnnusViewport = (typeof ANNUS_VIEWPORTS)[number];

const VIEWPORT_DIMENSIONS: Record<AnnusViewport, { width: number; height: number }> = {
	"390x844": { width: 390, height: 844 },
	"1440x900": { width: 1440, height: 900 },
};

export type AnnusParityRefusalCode = "REFERENCE_BYTE_DIFFERENCE" | "DECODED_PIXEL_DIFFERENCE";

export class AnnusParityRefusal extends Error {
	readonly code: AnnusParityRefusalCode;

	constructor(code: AnnusParityRefusalCode, message: string) {
		super(message);
		this.name = "AnnusParityRefusal";
		this.code = code;
	}
}

export function sha256Hex(bytes: Uint8Array): string {
	return createHash("sha256").update(bytes).digest("hex");
}

export interface DecodedPng {
	readonly width: number;
	readonly height: number;
	readonly channels: number;
	readonly pixels: Uint8Array;
}

function readUint32BigEndian(bytes: Uint8Array, offset: number): number {
	if (offset < 0 || offset + 4 > bytes.length) throw new Error("annus parity: truncated PNG integer");
	return (
		bytes[offset] * 0x1000000 +
		((bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3])
	);
}

/** Decode a non-interlaced 8-bit grayscale, gray+alpha, RGB, or RGBA PNG fixture. */
export function decodePng(bytes: Uint8Array): DecodedPng {
	if (
		bytes.length < 8 ||
		readUint32BigEndian(bytes, 0) !== 0x89504e47 ||
		readUint32BigEndian(bytes, 4) !== 0x0d0a1a0a
	) {
		throw new Error("annus parity: invalid or truncated PNG header");
	}
	let offset = 8;
	let width = 0;
	let height = 0;
	let channels = 0;
	let sawHeader = false;
	const idat: Uint8Array[] = [];
	let compressedLength = 0;

	while (offset < bytes.length) {
		if (offset + 12 > bytes.length) throw new Error("annus parity: truncated PNG chunk header");
		const length = readUint32BigEndian(bytes, offset);
		const typeOffset = offset + 4;
		const dataOffset = offset + 8;
		const dataEnd = dataOffset + length;
		const crcEnd = dataEnd + 4;
		if (crcEnd > bytes.length) throw new Error("annus parity: truncated PNG chunk");
		let type = "";
		for (let index = 0; index < 4; index++) type += String.fromCharCode(bytes[typeOffset + index]);

		if (type === "IHDR") {
			if (length < 13) throw new Error("annus parity: truncated PNG IHDR");
			width = readUint32BigEndian(bytes, dataOffset);
			height = readUint32BigEndian(bytes, dataOffset + 4);
			const bitDepth = bytes[dataOffset + 8];
			const colorType = bytes[dataOffset + 9];
			const compression = bytes[dataOffset + 10];
			const filterMethod = bytes[dataOffset + 11];
			const interlaceMethod = bytes[dataOffset + 12];
			if (bitDepth !== 8) throw new Error(`annus parity: unsupported PNG bit depth ${bitDepth}`);
			if (compression !== 0 || filterMethod !== 0) throw new Error("annus parity: unsupported PNG method");
			if (interlaceMethod !== 0) throw new Error("annus parity: interlaced PNG is unsupported");
			if (colorType === 0) channels = 1;
			else if (colorType === 2) channels = 3;
			else if (colorType === 4) channels = 2;
			else if (colorType === 6) channels = 4;
			else throw new Error(`annus parity: unsupported PNG color type ${colorType}`);
			if (width === 0 || height === 0) throw new Error("annus parity: empty PNG dimensions");
			sawHeader = true;
		} else if (type === "IDAT") {
			if (!sawHeader) throw new Error("annus parity: PNG IDAT before IHDR");
			idat.push(bytes.subarray(dataOffset, dataEnd));
			compressedLength += length;
		} else if (type === "IEND") {
			offset = crcEnd;
			break;
		}
		offset = crcEnd;
	}
	if (!sawHeader || idat.length === 0) throw new Error("annus parity: PNG has no image data");

	const compressed = new Uint8Array(compressedLength);
	let compressedOffset = 0;
	for (const part of idat) {
		compressed.set(part, compressedOffset);
		compressedOffset += part.length;
	}
	const inflated = inflateSync(compressed);
	const rowStride = width * channels;
	const expectedBytes = (rowStride + 1) * height;
	if (inflated.length < expectedBytes) throw new Error("annus parity: PNG image data is truncated");
	const pixels = new Uint8Array(rowStride * height);
	const bpp = channels;

	for (let y = 0; y < height; y++) {
		const sourceRow = y * (rowStride + 1);
		const filterType = inflated[sourceRow];
		if (filterType > 4) throw new Error(`annus parity: unsupported PNG filter ${filterType}`);
		const targetRow = y * rowStride;
		const previousRow = targetRow - rowStride;
		for (let x = 0; x < rowStride; x++) {
			const raw = inflated[sourceRow + 1 + x];
			const left = x >= bpp ? pixels[targetRow + x - bpp] : 0;
			const up = y > 0 ? pixels[previousRow + x] : 0;
			const upLeft = y > 0 && x >= bpp ? pixels[previousRow + x - bpp] : 0;
			let predictor = 0;
			if (filterType === 1) predictor = left;
			else if (filterType === 2) predictor = up;
			else if (filterType === 3) predictor = (left + up) >> 1;
			else if (filterType === 4) {
				const estimate = left + up - upLeft;
				const leftDistance = Math.abs(estimate - left);
				const upDistance = Math.abs(estimate - up);
				const upLeftDistance = Math.abs(estimate - upLeft);
				predictor = leftDistance <= upDistance && leftDistance <= upLeftDistance
					? left
					: upDistance <= upLeftDistance
						? up
						: upLeft;
			}
			pixels[targetRow + x] = (raw + predictor) & 0xff;
		}
	}
	return { width, height, channels, pixels };
}

export interface AnnusByteComparison {
	readonly candidate: string;
	readonly reference: string;
	readonly equal: true;
}

export function compareReferenceBytes(candidateBytes: Uint8Array, referenceBytes: Uint8Array): AnnusByteComparison {
	const candidate = sha256Hex(candidateBytes);
	const reference = sha256Hex(referenceBytes);
	if (candidate !== reference) {
		throw new AnnusParityRefusal(
			"REFERENCE_BYTE_DIFFERENCE",
			`local build sha256 ${candidate} differs from pinned reference sha256 ${reference}`,
		);
	}
	return { candidate, reference, equal: true };
}

export interface AnnusViewportComparison {
	readonly viewport: AnnusViewport;
	readonly width: number;
	readonly height: number;
	readonly candidateDecodedSha256: string;
	readonly referenceDecodedSha256: string;
	readonly pixelsEqual: true;
}

export function compareDecodedPixels(
	viewport: AnnusViewport,
	candidatePng: Uint8Array,
	referencePng: Uint8Array,
): AnnusViewportComparison {
	const expected = VIEWPORT_DIMENSIONS[viewport];
	if (!expected) throw new Error(`annus parity: unknown viewport ${String(viewport)}`);
	const candidate = decodePng(candidatePng);
	const reference = decodePng(referencePng);
	if (
		candidate.width !== expected.width ||
		candidate.height !== expected.height ||
		reference.width !== expected.width ||
		reference.height !== expected.height
	) {
		throw new AnnusParityRefusal(
			"DECODED_PIXEL_DIFFERENCE",
			`decoded dimensions differ from ${viewport}: candidate ${candidate.width}x${candidate.height}, reference ${reference.width}x${reference.height}`,
		);
	}
	let differs = candidate.channels !== reference.channels || candidate.pixels.length !== reference.pixels.length;
	if (!differs) {
		for (let index = 0; index < candidate.pixels.length; index++) {
			if (candidate.pixels[index] !== reference.pixels[index]) {
				differs = true;
				break;
			}
		}
	}
	if (differs) {
		throw new AnnusParityRefusal(
			"DECODED_PIXEL_DIFFERENCE",
			`decoded pixels differ at ${viewport} (${expected.width}x${expected.height})`,
		);
	}
	return {
		viewport,
		width: expected.width,
		height: expected.height,
		candidateDecodedSha256: sha256Hex(candidate.pixels),
		referenceDecodedSha256: sha256Hex(reference.pixels),
		pixelsEqual: true,
	};
}

export interface AnnusParityInput {
	readonly candidateBytes: Uint8Array;
	readonly referenceBytes: Uint8Array;
	readonly candidateViewports: Record<AnnusViewport, Uint8Array>;
	readonly referenceViewports: Record<AnnusViewport, Uint8Array>;
}

export interface AnnusParityReceipt {
	readonly sha256: AnnusByteComparison;
	readonly viewports: Record<AnnusViewport, AnnusViewportComparison>;
}

/** The compare consumer/export: byte parity first, then decoded pixels at both viewports. */
export function compareAnnusParity(input: AnnusParityInput): AnnusParityReceipt {
	const sha256 = compareReferenceBytes(input.candidateBytes, input.referenceBytes);
	const viewports = {} as Record<AnnusViewport, AnnusViewportComparison>;
	for (const viewport of ANNUS_VIEWPORTS) {
		const candidatePng = input.candidateViewports[viewport];
		const referencePng = input.referenceViewports[viewport];
		if (!candidatePng || !referencePng) throw new Error(`annus parity: missing fixture image at ${viewport}`);
		viewports[viewport] = compareDecodedPixels(viewport, candidatePng, referencePng);
	}
	return { sha256, viewports };
}
