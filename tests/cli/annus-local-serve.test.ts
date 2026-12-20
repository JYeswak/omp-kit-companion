/**
 * annus-local-serve (ompkit-ldla75.2): the loopback server returns the dist
 * entry bytes; a non-loopback bind is refused NON_LOOPBACK_SERVE; served bytes
 * differing from dist are refused SERVED_BYTES_MISMATCH.
 *
 * Fixture-only: every dist is written into an owned tmp dir. No Annus source,
 * no cloud surface, no dependency on the sibling Annus stages.
 */
import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	AnnusServeRefusal,
	assertAnnusServedMatchesDist,
	fetchAnnusServedEntry,
	readAnnusDistEntry,
	serveAnnusLocalDist,
	verifyAnnusServedMatchesDist,
} from "../../src/annus-local-serve.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

const ENTRY_HTML =
	"<!doctype html><html><head><meta charset=utf-8><title>annus fixture</title></head>" +
	"<body><main>local annus dist</main></body></html>\n";

function writeDist(dir: string, html: string = ENTRY_HTML): string {
	writeFileSync(join(dir, "index.html"), html);
	return dir;
}

async function refusalOf(fn: () => Promise<unknown>): Promise<AnnusServeRefusal | undefined> {
	try {
		await fn();
	} catch (error) {
		return error as AnnusServeRefusal;
	}
	return undefined;
}

test("annus-local-serve-assertion: the loopback server returns the dist entry bytes", async () => {
	const scratch = ownedTmp("annus-local-serve");
	const server = await serveAnnusLocalDist({ distDir: writeDist(scratch.path) });
	try {
		expect(server.host).toBe("127.0.0.1");
		expect(server.url.startsWith("http://127.0.0.1:")).toBe(true);
		const served = await fetchAnnusServedEntry(server.url);
		expect(served.status).toBe(200);
		expect(Buffer.from(served.bytes).toString("utf8")).toBe(ENTRY_HTML);
		expect(Buffer.from(readAnnusDistEntry(scratch.path)).toString("utf8")).toBe(ENTRY_HTML);
	} finally {
		server.close();
		scratch.cleanup();
	}
}, fixtureDeadlineS(15) * 1000);

test("NON_LOOPBACK_SERVE: a non-loopback bind host is refused and the loopback candidate still serves", async () => {
	const scratch = ownedTmp("annus-non-loopback");
	try {
		writeDist(scratch.path);
		for (const host of ["0.0.0.0", "::", "", "example.com", "192.168.1.5"]) {
			const refusal = await refusalOf(() => serveAnnusLocalDist({ distDir: scratch.path, host }));
			expect(refusal, `host ${JSON.stringify(host)} must be refused`).toBeDefined();
			expect(refusal).toBeInstanceOf(AnnusServeRefusal);
			expect(refusal?.code).toBe("NON_LOOPBACK_SERVE");
			expect(refusal?.message).toContain("NON_LOOPBACK_SERVE");
		}
		// The candidate suite stays green: the loopback bind serves the entry.
		const server = await serveAnnusLocalDist({ distDir: scratch.path, host: "127.0.0.1" });
		try {
			const served = await fetchAnnusServedEntry(server.url);
			expect(served.status).toBe(200);
			assertAnnusServedMatchesDist(served, readAnnusDistEntry(scratch.path));
		} finally {
			server.close();
		}
	} finally {
		scratch.cleanup();
	}
}, fixtureDeadlineS(15) * 1000);

test("annus-served-bytes-assertion: served bytes equal the dist bytes", async () => {
	const scratch = ownedTmp("annus-served-bytes");
	const server = await serveAnnusLocalDist({ distDir: writeDist(scratch.path) });
	try {
		const verification = await verifyAnnusServedMatchesDist(server.url, scratch.path);
		expect(verification.bytes).toBe(Buffer.byteLength(ENTRY_HTML));
		expect(verification.sha256.length).toBe(64);
	} finally {
		server.close();
		scratch.cleanup();
	}
}, fixtureDeadlineS(15) * 1000);

test("SERVED_BYTES_MISMATCH: served bytes differing by one byte are refused and the matching dist verifies", async () => {
	const scratch = ownedTmp("annus-bytes-mismatch");
	const servedRoot = join(scratch.path, "served");
	const referenceRoot = join(scratch.path, "reference");
	mkdirSync(servedRoot, { recursive: true });
	mkdirSync(referenceRoot, { recursive: true });
	writeDist(servedRoot);
	writeDist(referenceRoot, ENTRY_HTML.replace("local annus dist", "local annus dist!"));
	const server = await serveAnnusLocalDist({ distDir: servedRoot });
	try {
		let refusal: unknown;
		try {
			await verifyAnnusServedMatchesDist(server.url, referenceRoot);
		} catch (error) {
			refusal = error;
		}
		expect(refusal, "one-byte-different reference must be refused").toBeDefined();
		expect(refusal).toBeInstanceOf(AnnusServeRefusal);
		expect((refusal as AnnusServeRefusal).code).toBe("SERVED_BYTES_MISMATCH");
		expect((refusal as AnnusServeRefusal).message).toContain("SERVED_BYTES_MISMATCH");
		// The candidate suite stays green: the matching dist verifies.
		const verification = await verifyAnnusServedMatchesDist(server.url, servedRoot);
		expect(verification.bytes).toBe(Buffer.byteLength(ENTRY_HTML));
	} finally {
		server.close();
		scratch.cleanup();
	}
}, fixtureDeadlineS(15) * 1000);
