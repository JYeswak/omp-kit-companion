import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";

/** Provide the fake tern snapshot and seat-names store that make one reviewer name live for pr open tests. */
export function initLiveReviewer(name = "Review265xy"): void {
	const live = ownedTmp("pr-live-reviewer");
	const bin = join(live.path, "bin");
	const names = join(live.path, "seat-names");
	mkdirSync(bin, { recursive: true });
	mkdirSync(names, { recursive: true });
	writeFileSync(join(names, "live.json"), JSON.stringify({ schema: 1, name }));
	const snapshot = JSON.stringify({ panes: [{ pane: "41", omp_session_file: join(live.path, "session_live.jsonl") }] });
	writeFileSync(join(bin, "tern"), `#!/bin/sh\ncat <<'JSONATEOYZ'\n${snapshot}\nJSONATEOYZ\n`, { mode: 0o755 });
	chmodSync(join(bin, "tern"), 0o755);
	process.env.OMP_KIT_SEAT_NAMES_DIR = names;
	process.env.TERN_PANE = "41";
	process.env.PATH = `${bin}:${process.env.PATH ?? ""}`;
}
