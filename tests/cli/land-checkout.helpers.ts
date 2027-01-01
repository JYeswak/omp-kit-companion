import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { git, scratch } from "./private-index-land.helpers.ts";

export function writeFakeOvnfs(fakeBin: string): void {
	const script = [
		"#!/bin/sh",
		"case \"$1\" in",
		"  ls)",
		"    if [ \"$OVNFS_FAIL\" = \"ls\" ]; then printf 'ovnfs ls boom\\n' >&2; exit 1; fi",
		"    if [ -n \"$OVNFS_LS_FAIL_AFTER_RM\" ] && [ -s \"$OVNFS_RM_LOG\" ]; then printf 'ovnfs ls unavailable after rm\\n' >&2; exit 1; fi",
		"    if [ -n \"$OVNFS_RM_LOG\" ] && [ -s \"$OVNFS_RM_LOG\" ]; then",
		"      printf '%s' \"$OVNFS_LS_JSON\" | python3 -c 'import json,os,sys; d=json.load(sys.stdin); gone=set(open(os.environ[\"OVNFS_RM_LOG\"]).read().split()); d[\"checkouts\"]=[r for r in d.get(\"checkouts\",[]) if r.get(\"name\") not in gone]; json.dump(d,sys.stdout)'",
		"    else",
		"      printf '%s' \"$OVNFS_LS_JSON\"",
		"    fi",
		"    ;;",
		"  diff)",
		"    if [ \"$OVNFS_FAIL\" = \"diff\" ]; then printf 'ovnfs diff boom\\n' >&2; exit 1; fi",
		"    if [ -n \"$OVNFS_SLEEP_S\" ]; then sleep \"$OVNFS_SLEEP_S\"; fi",
		"    name=\"$2\"",
		"    if [ -f \"$OVNFS_DIFF_DIR/$name.json\" ]; then cat \"$OVNFS_DIFF_DIR/$name.json\"; else printf '{\"changes\":[]}'; fi",
		"    ;;",
		"  rm)",
		"    if [ \"$OVNFS_FAIL\" = \"rm\" ]; then printf 'ovnfs rm boom\\n' >&2; exit 1; fi",
		"    name=\"$2\"",
		"    printf '%s\\n' \"$name\" >> \"$OVNFS_RM_LOG\"",
		"    exit 0",
		"    ;;",
		"  *) exit 2 ;;",
		"esac",
		"",
	].join("\n");
	writeFileSync(join(fakeBin, "ovnfs"), script);
	chmodSync(join(fakeBin, "ovnfs"), 0o755);
}

export function checkoutSetup(work: string, names: { name: string; files: Record<string, string>; diff: { path: string; status: string }[]; touched?: string }[]): { lsJson: string; diffDir: string; rmLog: string } {
	const repo = git(work, ["rev-parse", "--show-toplevel"]).trim();
	const rows = [];
	const diffDir = join(scratch, `co-diff-${globalThis.fixtureNumber++}`);
	mkdirSync(diffDir, { recursive: true });
	const rmLog = join(scratch, `co-rm-${globalThis.fixtureNumber++}.log`);
	writeFileSync(rmLog, "");
	for (const entry of names) {
		const coDir = join(scratch, `${entry.name}-${globalThis.fixtureNumber++}`);
		mkdirSync(coDir, { recursive: true });
		for (const [rel, content] of Object.entries(entry.files)) {
			const parts = rel.split("/");
			if (parts.length > 1) mkdirSync(join(coDir, ...parts.slice(0, -1)), { recursive: true });
			writeFileSync(join(coDir, rel), content);
		}
		rows.push({ name: entry.name, id: `instance-${entry.name}`, path: coDir, source: repo, dirty: true, created: new Date().toISOString(), touched: entry.touched ?? new Date().toISOString() });
		writeFileSync(join(diffDir, `${entry.name}.json`), JSON.stringify({ changes: entry.diff }));
	}
	return { lsJson: JSON.stringify({ checkouts: rows }), diffDir, rmLog };
}

export function rmLogNames(rmLog: string): string[] {
	const text = readFileSync(rmLog, "utf8").trim();
	if (text.length === 0) return [];
	return text.split("\n").map((line) => line.trim()).filter((line) => line.length > 0);
}

export function firstCheckoutPath(lsJson: string): string {
	const parsed: unknown = JSON.parse(lsJson);
	if (parsed === null || typeof parsed !== "object" || !("checkouts" in parsed)) throw new Error("bad lsJson");
	const checkouts: unknown = parsed.checkouts;
	if (!Array.isArray(checkouts) || checkouts.length === 0) throw new Error("bad lsJson checkouts");
	const first: unknown = checkouts[0];
	if (first === null || typeof first !== "object" || !("path" in first)) throw new Error("bad lsJson row");
	const path: unknown = first.path;
	if (typeof path !== "string" || path.length === 0) throw new Error("bad lsJson path");
	return path;
}

export function ovnfsEnv(setup: { lsJson: string; diffDir: string; rmLog: string }, fail = "", sleepS = ""): Record<string, string> {
	return { OVNFS_LS_JSON: setup.lsJson, OVNFS_DIFF_DIR: setup.diffDir, OVNFS_RM_LOG: setup.rmLog, OVNFS_FAIL: fail, OVNFS_SLEEP_S: sleepS };
}
