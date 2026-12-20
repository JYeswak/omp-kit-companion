// Stand-in kit-seat inbox consumer for CLI subprocess tests: the CLI runs in
// another process and fs.watch delivers no event on this checkout volume, so
// a tiny fixture process polls the request folder and writes a typed
// delivered receipt for each request (integration tests against the real
// subprocess need real cross-process progress).
import { createHash } from "node:crypto";
import { appendFileSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const home = process.argv[2];
if (home === undefined) process.exit(2);
const requests = join(home, ".local", "state", "omp-kit", "seat", "requests");

function drain(): void {
	let panes: string[];
	try { panes = readdirSync(requests); } catch { return; }
	for (const pane of panes) {
		let names: string[];
		try { names = readdirSync(join(requests, pane)); } catch { continue; }
		for (const name of names) {
			if (!name.endsWith(".json") || name.endsWith(".receipt.json")) continue;
			const path = join(requests, pane, name);
			try {
				const raw = readFileSync(path, "utf8");
				const request = JSON.parse(raw) as { request_id: string; nonce: string; pane_id: string; repo: string; session_id: string; session_file: string };
				const now = Date.now();
				writeFileSync(join(requests, pane, `${request.request_id}.receipt.json`), JSON.stringify({
					schema: 1, request_id: request.request_id,
					payload_sha256: createHash("sha256").update(raw).digest("hex"),
					repo: request.repo, session_id: request.session_id, session_file: request.session_file,
					pane_id: request.pane_id, nonce: request.nonce,
					status: "delivered", ok: true, code: "OK", state: null,
					deliver_as: "followUp", trigger_turn: true, delivered_at: now, observed: "turn_start", written_at: now,
				}));
				appendFileSync(join(home, "stub-state", "sends.log"), "ntm-send-call\n");
				rmSync(path, { force: true });
			} catch { /* next pass retries a partially written file */ }
		}
	}
}

for (;;) {
	drain();
	const { promise, resolve } = Promise.withResolvers<void>();
	setTimeout(resolve, 5);
	await promise;
}
