/**
 * annus-local-serve (ompkit-ldla75.2): serve a fixture/local Annus dist over a
 * loopback-only node:http server, and prove the served entry returns the dist
 * bytes.
 *
 * Two named domain refusals, no cloud surface:
 * - NON_LOOPBACK_SERVE: any bind host outside the loopback set is refused
 *   before a socket opens. The server never listens on a non-loopback
 *   interface, so there is no public alias to audit.
 * - SERVED_BYTES_MISMATCH: a served body whose hash differs from the dist
 *   file bytes (including a non-200 served entry) is refused at the serve
 *   consumer.
 */
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join, resolve, sep } from "node:path";

/** Hosts a local Annus server may bind: loopback interfaces only. */
export const ANNUS_LOOPBACK_HOSTS = ["127.0.0.1", "::1", "localhost"] as const;

export type AnnusServeRefusalCode = "NON_LOOPBACK_SERVE" | "SERVED_BYTES_MISMATCH";

/** Named domain refusal thrown by the serve consumer/exports below. */
export class AnnusServeRefusal extends Error {
	readonly code: AnnusServeRefusalCode;
	constructor(code: AnnusServeRefusalCode, detail: string) {
		super(`${code}: ${detail}`);
		this.name = "AnnusServeRefusal";
		this.code = code;
	}
}

/** Refuse any bind host that is not a loopback interface. */
export function assertAnnusLoopbackHost(host: string): void {
	if (!ANNUS_LOOPBACK_HOSTS.includes(host as (typeof ANNUS_LOOPBACK_HOSTS)[number])) {
		throw new AnnusServeRefusal(
			"NON_LOOPBACK_SERVE",
			`refusing non-loopback bind host ${JSON.stringify(host)}; serve the local Annus dist on a loopback interface only`,
		);
	}
}

export interface AnnusServeOptions {
	/** Directory holding the local Annus dist (must contain index.html). */
	distDir: string;
	/** Bind host; defaults to 127.0.0.1. Anything outside ANNUS_LOOPBACK_HOSTS is refused. */
	host?: string;
	/** Bind port; defaults to 0 (ephemeral). */
	port?: number;
}

export interface AnnusLocalServer {
	/** Base URL of the served dist, e.g. http://127.0.0.1:51234/ */
	url: string;
	host: string;
	port: number;
	distDir: string;
	close(): void;
}

const ANNUS_ENTRY = "index.html";

const CONTENT_TYPES: Record<string, string> = {
	".html": "text/html; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".mjs": "text/javascript; charset=utf-8",
	".json": "application/json; charset=utf-8",
	".svg": "image/svg+xml",
	".png": "image/png",
	".ico": "image/x-icon",
	".txt": "text/plain; charset=utf-8",
};

function contentTypeFor(name: string): string {
	const dot = name.lastIndexOf(".");
	const ext = dot < 0 ? "" : name.slice(dot);
	return CONTENT_TYPES[ext] ?? "application/octet-stream";
}

/**
 * Serve the local Annus dist over HTTP on a loopback interface.
 * Refuses NON_LOOPBACK_SERVE before any socket opens.
 */
export async function serveAnnusLocalDist(options: AnnusServeOptions): Promise<AnnusLocalServer> {
	const host = options.host ?? "127.0.0.1";
	assertAnnusLoopbackHost(host);
	const distDir = resolve(options.distDir);
	let server: Server;
	server = createServer((request, response) => {
		if (request.method !== "GET") {
			response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
			response.end("not found");
			return;
		}
		const pathname = new URL(request.url ?? "/", "http://loopback").pathname;
		const parts = pathname.split("/");
		if (parts.includes("..")) {
			response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
			response.end("not found");
			return;
		}
		const rel = parts.filter((part) => part !== "" && part !== ".").join(sep) || ANNUS_ENTRY;
		const filePath = join(distDir, rel);
		let body: Uint8Array;
		try {
			if (!statSync(filePath).isFile()) throw new Error("not a file");
			body = readFileSync(filePath);
		} catch {
			response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
			response.end("not found");
			return;
		}
		response.writeHead(200, { "content-type": contentTypeFor(rel), "content-length": body.length });
		response.end(body);
	});
	const { promise: listening, resolve: onListen, reject: onError } = Promise.withResolvers<void>();
	server.once("error", onError);
	server.listen(options.port ?? 0, host, () => {
		server.off("error", onError);
		onListen();
	});
	await listening;
	const address = server.address();
	const port =
		typeof address === "object" && address !== null ? address.port : (options.port ?? 80);
	const authority = host.includes(":") ? `[${host}]:${port}` : `${host}:${port}`;
	return {
		url: `http://${authority}/`,
		host,
		port,
		distDir,
		close() {
			server.closeAllConnections();
			server.close();
		},
	};
}

/** Read the dist entry bytes straight from the dist directory. */
export function readAnnusDistEntry(distDir: string, entry: string = ANNUS_ENTRY): Uint8Array {
	return readFileSync(join(resolve(distDir), entry));
}

/** Fetch the served entry bytes over HTTP from a running local server. */
export async function fetchAnnusServedEntry(url: string): Promise<{ status: number; bytes: Uint8Array }> {
	const response = await fetch(url);
	return { status: response.status, bytes: new Uint8Array(await response.arrayBuffer()) };
}

function sha256Hex(bytes: Uint8Array): string {
	return createHash("sha256").update(bytes).digest("hex");
}

/**
 * Prove served bytes reproduce the dist entry bytes exactly.
 * Refuses SERVED_BYTES_MISMATCH when the served body hash differs from the
 * file bytes, including a non-200 served entry.
 */
export function assertAnnusServedMatchesDist(
	served: { status: number; bytes: Uint8Array },
	expected: Uint8Array,
): void {
	if (served.status !== 200) {
		throw new AnnusServeRefusal(
			"SERVED_BYTES_MISMATCH",
			`served entry status ${served.status} is not 200, so the served body hash cannot match the dist file bytes`,
		);
	}
	if (sha256Hex(served.bytes) !== sha256Hex(expected)) {
		throw new AnnusServeRefusal(
			"SERVED_BYTES_MISMATCH",
			`served body hash ${sha256Hex(served.bytes)} differs from dist file hash ${sha256Hex(expected)} (${served.bytes.length} served bytes, ${expected.length} dist bytes)`,
		);
	}
}

export interface AnnusServedVerification {
	bytes: number;
	sha256: string;
}

/**
 * Serve-consumer verification: fetch the served entry from a running local
 * server and prove its hash matches the dist file bytes.
 * Refuses SERVED_BYTES_MISMATCH when the served bytes differ from dist.
 */
export async function verifyAnnusServedMatchesDist(
	url: string,
	distDir: string,
): Promise<AnnusServedVerification> {
	const expected = readAnnusDistEntry(distDir);
	const served = await fetchAnnusServedEntry(url);
	assertAnnusServedMatchesDist(served, expected);
	return { bytes: expected.length, sha256: sha256Hex(expected) };
}
