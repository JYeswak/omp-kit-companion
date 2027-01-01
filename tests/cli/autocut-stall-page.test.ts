import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { createFixture, fixtureDeadlineS, type PageFixture } from "./lib/autocut-page-fixture.ts";

const CHIEF = "@[local:user:josh+peachleopard]";

function storeScript(rc: number, sleepSeconds = 0): string {
	return `#!/usr/bin/env python3\n# qualification-state\nimport sys\n${sleepSeconds > 0 ? `import time\ntime.sleep(${sleepSeconds})\n` : ""}sys.exit(${rc})\n`;
}

function addStallCommit(f: PageFixture, version: string, store: string, label: string): string {
	writeFileSync(join(f.repo, "package.json"), `{"name":"fixture","version":"${version}"}\n`);
	writeFileSync(join(f.repo, "scripts", "full-suite-verdict-store.py"), store, { mode: 0o755 });
	writeFileSync(join(f.repo, "changelog.d", `ompkit-stall-${label}.md`), `### Added\n- Stall fixture ${label}.\n`);
	writeFileSync(join(f.repo, "note.txt"), `stall ${label}\n`);
	f.git(["-C", f.repo, "add", "-A"]);
	f.git(["-C", f.repo, "commit", "-q", "-m", `stall fixture ${label}`, "-m", `Bead: ompkit-stall-${label}`, "--no-verify"]);
	const sha = f.git(["-C", f.repo, "rev-parse", "HEAD"]);
	const tree = f.git(["-C", f.repo, "rev-parse", `${sha}^{tree}`]);
	writeFileSync(join(f.verdictCache, `${tree}.main.fixture.json`), "{}\n");
	return sha;
}

function publishMain(f: PageFixture): string {
	f.git(["-C", f.repo, "push", "-q", "origin", "main"]);
	f.git(["-C", f.repo, "fetch", "-q", "origin"]);
	return f.git(["-C", f.repo, "rev-parse", "refs/remotes/origin/main"]);
}

function ackFile(f: PageFixture, key: string): string {
	return join(f.repo, ".git", "omp-kit", "autocut-page", "ack", `${createHash("sha256").update(key).digest("hex")}.json`);
}

test("three timeouts page, then deduplicate", async () => {
	const f = createFixture("stall-three");
	try {
		f.git(["-C", f.repo, "tag", "v0.1.1", f.candidate]);
		const shas = [
			addStallCommit(f, "0.2.0", storeScript(124), "020"),
			addStallCommit(f, "0.2.1", storeScript(124), "021"),
			addStallCommit(f, "0.2.2", storeScript(124), "022"),
		];
		const main = publishMain(f);
		expect(main).toBe(shas[2]);

		const quiet = await f.runAutocut(["run", "--now", "--max-candidates", "2"]);
		expect(quiet.rc).toBe(0);
		expect(f.rows().some((row) => row.action === "STALLED")).toBe(false);
		expect(f.vbCalls()).toHaveLength(0);
		const beforePaged = f.rows().length;

		const paged = await f.runAutocut(["run", "--now"]);
		expect(paged.rc).toBe(0);
		const rows = f.rows().slice(beforePaged);
		const stalled = rows.filter((row) => row.action === "STALLED");
		expect(stalled).toHaveLength(1);
		const row = stalled[0]!;
		expect(row.mode).toBe("run");
		expect(row.source).toBe(main);
		expect(row.version).toBe("0.2.2");
		expect(String(row.reason)).toContain("stage=verdict");
		expect(String(row.reason)).toContain(`last candidate=${shas[0]}`);
		const stalledIndex = rows.findIndex((entry) => entry.action === "STALLED");
		const waitIndex = rows.findIndex((entry) => entry.action === "WAIT");
		expect(stalledIndex).toBeGreaterThanOrEqual(0);
		expect(waitIndex).toBeGreaterThan(stalledIndex);

		const calls = await f.waitForCalls(1, 8);
		expect(calls).toHaveLength(1);
		const call = calls[0]!;
		expect(call.key).toBe(`autocut-release:fixture/repo:${main}:0.2.2:STALLED`);
		expect(call.text).toContain(CHIEF);
		expect(call.text).toContain("RELEASE STALLED");
		expect(call.text).toContain(`source=${main}`);
		expect(call.text).toContain("version=0.2.2");
		expect(call.text).toContain("stage=verdict");
		expect(call.text).toContain(shas[0]!);
		expect(call.args.join("\n")).not.toContain("stage=verdict");
		expect(await f.waitForFile(ackFile(f, call.key), 8)).toBe(true);

		const repeated = await f.runAutocut(["run", "--now"]);
		expect(repeated.rc).toBe(0);
		expect(f.rows().filter((entry) => entry.action === "STALLED")).toHaveLength(2);
		const quietUntil = Date.now() + fixtureDeadlineS(1) * 1000;
		while (Date.now() < quietUntil && f.vbCalls().length === 1) {
			await new Promise((resolve) => setTimeout(resolve, 20));
		}
		expect(f.vbCalls()).toHaveLength(1);
	} finally {
		f.cleanup();
	}
}, fixtureDeadlineS(120) * 1000);

test("full cycle pages while verdict is still held", async () => {
	const f = createFixture("stall-held");
	try {
		f.git(["-C", f.repo, "tag", "v0.1.1", f.candidate]);
		const sha = addStallCommit(f, "0.2.0", storeScript(1, 8), "held");
		const main = publishMain(f);
		expect(main).toBe(sha);
		const running = f.runAutocut(["run", "--now"], { AUTOCUT_WATCH_CYCLE_S: "4" });
		const diag = await f.waitForDiag((doc) => doc.status === "delivered", 12);
		const during = f.rows();
		const stalled = during.filter((row) => row.action === "STALLED");
		expect(stalled).toHaveLength(1);
		expect(during.some((row) => row.action === "WAIT")).toBe(false);
		const row = stalled[0]!;
		expect(row.mode).toBe("run");
		expect(row.source).toBe(main);
		expect(row.version).toBe("0.2.0");
		expect(String(row.reason)).toContain("stage=verdict");
		expect(String(row.reason)).toContain(`last candidate=${sha}`);
		const call = f.vbCalls()[0]!;
		expect(call.key).toBe(`autocut-release:fixture/repo:${main}:0.2.0:STALLED`);
		expect(call.text).toContain(CHIEF);
		expect(call.text).toContain("RELEASE STALLED");
		expect(call.text).toContain(`source=${main}`);
		expect(call.text).toContain("version=0.2.0");
		expect(call.text).toContain("stage=verdict");
		expect(call.text).toContain(sha);
		expect(diag.action).toBe("STALLED");
		const run = await running;
		expect(run.rc).toBe(0);
		const finalRows = f.rows();
		const stalledIndex = finalRows.findIndex((entry) => entry.action === "STALLED");
		const waitIndex = finalRows.findIndex((entry) => entry.action === "WAIT");
		expect(stalledIndex).toBeGreaterThanOrEqual(0);
		expect(waitIndex).toBeGreaterThan(stalledIndex);
		expect(f.vbCalls()).toHaveLength(1);
	} finally {
		f.cleanup();
	}
}, fixtureDeadlineS(120) * 1000);

test("non-124 verdict resets timeout streak", async () => {
	const f = createFixture("stall-reset");
	try {
		f.git(["-C", f.repo, "tag", "v0.1.1", f.candidate]);
		const shas = [
			addStallCommit(f, "0.2.0", storeScript(124), "020"),
			addStallCommit(f, "0.2.1", storeScript(124), "021"),
			addStallCommit(f, "0.2.2", storeScript(124), "022"),
			addStallCommit(f, "0.2.3", storeScript(1), "023"),
			addStallCommit(f, "0.2.4", storeScript(124), "024"),
			addStallCommit(f, "0.2.5", storeScript(124), "025"),
		];
		const main = publishMain(f);
		expect(main).toBe(shas[5]);
		const run = await f.runAutocut(["run", "--now"]);
		expect(run.rc).toBe(0);
		const stalled = f.rows().filter((row) => row.action === "STALLED");
		expect(stalled).toHaveLength(1);
		expect(stalled[0]?.source).toBe(main);
		expect(stalled[0]?.version).toBe("0.2.5");
		expect(String(stalled[0]?.reason)).toContain(`last candidate=${shas[0]}`);
		const calls = await f.waitForCalls(1, 8);
		expect(calls).toHaveLength(1);
		expect(calls[0]!.key).toBe(`autocut-release:fixture/repo:${main}:0.2.5:STALLED`);
		expect(await f.waitForFile(ackFile(f, calls[0]!.key), 8)).toBe(true);
	} finally {
		f.cleanup();
	}
}, fixtureDeadlineS(120) * 1000);
