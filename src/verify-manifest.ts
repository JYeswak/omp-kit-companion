/**
 * verify-manifest: regenerate the gitignored MANIFEST.tsv inside a verify export.
 *
 * VERIFYMANIFEST1: the history-bearing export checkout never carries MANIFEST.tsv (it is gitignored),
 * but the gates (fresh-gate.sh, commit-preflight.py) generate it from scripts/build-manifest.sh when
 * absent. The export replays the same step so a box that reads MANIFEST.tsv sees the judged tree,
 * not ENOENT. Only when missing: a candidate that tracks its own MANIFEST.tsv is left alone.
 */
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { run } from "./kitlib/run.ts";

const text = (b: Uint8Array) => new TextDecoder().decode(b);

/** Regenerates exportDir/MANIFEST.tsv via the candidate's own generator when absent.
 * Returns a failure reason for exportFailed, or null when the replay may proceed. */
export async function ensureExportManifest(exportDir: string, exportTmp: string, replayEnv: Record<string, string>, log: string[]): Promise<string | null> {
	const manifestPath = join(exportDir, "MANIFEST.tsv");
	if (existsSync(manifestPath) || !existsSync(join(exportDir, "scripts", "build-manifest.sh"))) return null;
	const generated = await run(["sh", "scripts/build-manifest.sh", "--stdout"], { cwd: exportDir, deadline_s: 300, env: { ...replayEnv, TMPDIR: exportTmp } });
	if (generated.rc !== 0 || generated.timed_out || generated.killed || generated.truncated || generated.total_truncated) return `export manifest generation failed rc ${generated.rc ?? "null"}: ${(text(generated.stderr).trim() || text(generated.stdout).trim() || (generated.timed_out ? "manifest generation timed out" : generated.killed ? "manifest generation was killed" : "manifest generation produced no error text")).slice(0, 200)}${generated.truncated || generated.total_truncated ? " (output truncated)" : ""}`;
	try {
		writeFileSync(manifestPath, generated.stdout);
	} catch (error) {
		return `export manifest write failed: ${error instanceof Error ? error.message : String(error)}`.slice(0, 300);
	}
	log.push(`export manifest generated ${manifestPath} (${generated.stdout.byteLength} bytes)`);
	return null;
}
