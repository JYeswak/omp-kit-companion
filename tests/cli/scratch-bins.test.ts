// ompkit-774u.15 SCRATCHBIN1 A and B: an owner record names the bin a scratch dir goes to when its work ends, a hold is
// bounded to 14 days and never reaped while it stands, and the owner's release records the bin with the reference that
// proves where the content went.
import { afterAll, afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { reapLogPath } from "../../src/scratch.ts";
import { applyQuarantineExpiry, createScratch, defaultRunner, diagnoseOwnerFailure, inspectOne, inspectSession, parseOwnerFile, parseOwnerFileEx, quarantineDir, quarantineEntryFor, releaseScratch, scratchContent, SCRATCH_BINS,
	type InspectDeps, type LivenessDeps, type ScratchRunner } from "../../src/scratch.ts";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";
afterAll(cleanupAllOwnedTmp);

const repo = resolve(import.meta.dir, "../..");
const scratchParent = join(repo, "var", "agent-tmp");
mkdirSync(scratchParent, { recursive: true });
const NOW = Date.parse("2026-10-18T20:00:00.000Z");
const CREATED = "2026-10-18T17:32:44.000Z";

const cleanup: string[] = [];
const saved = { roots: process.env.OMP_KIT_SCRATCH_ROOTS, state: process.env.XDG_STATE_HOME };
afterEach(() => {
	for (const dir of cleanup.splice(0)) rmSync(dir, { recursive: true, force: true });
	for (const [key, value] of [["OMP_KIT_SCRATCH_ROOTS", saved.roots], ["XDG_STATE_HOME", saved.state]] as const) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
});

const clearRun: ScratchRunner = () => ({ code: 1, stdout: "", stderr: "" });
// No such pid: the kitlib proc incarnation probe is planted dead to match (ompkit-5m6ej).
const noPid: LivenessDeps = { signalAlive: () => false, psVisible: () => false, processStart: () => null,
	probe: (owner) => ({ state: "dead", evidence: { pid: owner.pid, recorded_start: owner.start, observed_start: null, stat: null, signal0: "esrch", reason: "planted: no such pid" } }) };
const deps = (extra: Partial<InspectDeps> = {}): InspectDeps => ({ liveness: noPid, run: clearRun, now: NOW, ...extra });
const ownerText = (pid: number, extra = "", created = CREATED) => `pid=${pid}\nlabel=work\nrepo=${repo}\ncreated=${created}\n${extra}`;

function fixture(owner: string, label = "work"): { dir: string; root: string; home: string } {
	const root = ownedTmp("bins", { root: scratchParent }).path;
	const home = ownedTmp("bins-home", { root: scratchParent }).path;
	cleanup.push(root, home);
	process.env.OMP_KIT_SCRATCH_ROOTS = root;
	process.env.XDG_STATE_HOME = join(home, "state");
	mkdirSync(process.env.XDG_STATE_HOME, { recursive: true });
	const dir = join(root, `${label}.${process.pid}`);
	mkdirSync(dir);
	writeFileSync(join(dir, ".owner"), owner);
	return { dir, root, home };
}

test("the four bins exist and an owner record carries bin, purpose and bead; no bin means unbinned", () => {
	expect([...SCRATCH_BINS]).toEqual(["throwaway", "evidence", "promote", "hold"]);
	expect(parseOwnerFile(ownerText(42))).toMatchObject({ bin: null, purpose: null, bead: null, expires: null });
	expect(parseOwnerFile(ownerText(42, "bin=throwaway\npurpose=probe\n"))).toMatchObject({ bin: "throwaway", purpose: "probe", bead: null });
	expect(parseOwnerFile(ownerText(42, "bin=evidence\nbead=ompkit-774u.15\n"))).toMatchObject({ bin: "evidence", bead: "ompkit-774u.15" });
	expect(parseOwnerFile(JSON.stringify({ pid: 42, label: "w", repo, created: CREATED, bin: "promote" }))).toMatchObject({ bin: "promote" });
});

test("a malformed bin group makes the owner record malformed: unknown bin, purpose alone, a bad token, expires on a non-hold", () => {
	for (const extra of ["bin=archive\n", "purpose=probe\n", "bin=throwaway\nexpires=2026-10-20\n", "bin=throwaway\npurpose=has space\n",
		`bin=throwaway\npurpose=${"p".repeat(41)}\n`, "bin=throwaway\nbead=-bad\n", "bin=\n"])
		expect({ extra, parsed: parseOwnerFile(ownerText(42, extra)) }).toEqual({ extra, parsed: null });
	expect(parseOwnerFile(ownerText(42, `bin=throwaway\npurpose=${"p".repeat(40)}\n`))).not.toBeNull();
});

test("a lone bead without a bin is valid (scratch new records the owning bead; unbinned)", () => {
	expect(parseOwnerFile(ownerText(42, "bead=ompkit-1\n"))).toMatchObject({ bin: null, bead: "ompkit-1" });
	expect(parseOwnerFile(ownerText(42, "bead=-bad\n"))).toBeNull();
});

test("a hold needs a bead and an expiry no later than 14 days after creation, and stays inside the pattern", () => {
	const hold = (extra: string) => parseOwnerFile(ownerText(42, `bin=hold\n${extra}`));
	expect(hold("bead=ompkit-1\nexpires=2026-10-25\n")).toMatchObject({ bin: "hold", bead: "ompkit-1", expires: "2026-10-25" });
	expect(hold("bead=ompkit-1\nexpires=2026-11-01T17:32:44Z\n")).not.toBeNull();
	expect(hold("bead=ompkit-1\nexpires=2026-11-01T17:32:45Z\n")).toBeNull();
	expect(hold("bead=ompkit-1\nexpires=2026-10-18T17:32:44Z\n")).toBeNull();
	expect(hold("bead=ompkit-1\nexpires=2026-10-01\n")).toBeNull();
	expect(hold("expires=2026-10-25\n")).toBeNull();
	expect(hold("bead=ompkit-1\n")).toBeNull();
	for (const bad of ["tomorrow", "2026-13-40", "2026-10-25T10", "2026-10-25 10:00:00Z", "2026-10-25T10:00:00+02:00"]) expect({ bad, parsed: hold(`bead=ompkit-1\nexpires=${bad}\n`) }).toEqual({ bad, parsed: null });
	const started = performance.now();
	expect(hold(`bead=ompkit-1\nexpires=2026-10-25T10:00${":00".repeat(20_000)}x\n`)).toBeNull();
	expect(performance.now() - started).toBeLessThan(500);
});

test("a hold outlives its dead owner until it expires, then it is flagged and never reaped; any other dead owner is reaped as before", () => {
	const root = ownedTmp("bins-hold", { root: scratchParent }).path;
	cleanup.push(root);
	const plant = (name: string, extra: string): string => {
		const dir = join(root, name);
		mkdirSync(dir);
		writeFileSync(join(dir, ".owner"), ownerText(Number(name.split(".")[1]), extra));
		return dir;
	};
	const held = plant("work.59801", "bin=hold\nbead=ompkit-1\nexpires=2026-10-25\n");
	const expired = plant("work.59802", "bin=hold\nbead=ompkit-1\nexpires=2026-10-19\n");
	const plain = plant("work.59803", "bin=throwaway\n");
	expect(inspectSession(held, root, deps())).toMatchObject({ action: "LIVE", reason: "held-by-bead" });
	expect(inspectSession(expired, root, deps({ now: Date.parse("2026-10-20T00:00:00Z") }))).toMatchObject({ action: "SKIP", reason: "hold-expired-unbinned" });
	expect(inspectSession(plain, root, deps())).toMatchObject({ action: "REAP", reason: "owner-dead-no-open-fds" });
	expect(existsSync(expired)).toBe(true);
});

test("createScratch records the bin group and refuses an invalid one before creating anything", () => {
	const root = ownedTmp("bins-create", { root: scratchParent }).path;
	cleanup.push(root);
	process.env.OMP_KIT_SCRATCH_ROOTS = join(root, "var", "agent-tmp");
	const live: LivenessDeps = { ...noPid, processStart: () => "Mon Oct 18 17:32:44 2026" };
	const ok = createScratch("probe", root, deps({ liveness: live }), { bin: "hold", purpose: "probe", bead: "ompkit-774u.15", expires: "2026-10-25" }, false, join(root, "scratch-budgets.json"));
	expect(ok).toMatchObject({ ok: true, reason: "created" });
	expect(parseOwnerFile(readFileSync(join(ok.dir, ".owner"), "utf8"))).toMatchObject({ bin: "hold", purpose: "probe", bead: "ompkit-774u.15", expires: "2026-10-25" });
	const bad = createScratch("other", root, deps({ liveness: live }), { bin: "hold", purpose: "probe" }, false, join(root, "scratch-budgets.json"));
	expect(bad).toMatchObject({ ok: false, reason: "bin-invalid" });
	expect(existsSync(join(root, "var", "agent-tmp", `other.${process.pid}`))).toBe(false);
});

test("createScratch records a declared byte budget and refuses zero, negative and non-integer budgets", () => {
	const root = ownedTmp("bins-budget", { root: scratchParent }).path;
	cleanup.push(root);
	process.env.OMP_KIT_SCRATCH_ROOTS = join(root, "var", "agent-tmp");
	const live: LivenessDeps = { ...noPid, processStart: () => "Mon Oct 18 17:32:44 2026" };
	const ok = createScratch("probe", root, deps({ liveness: live }), { budgetBytes: 1000 }, false, join(root, "scratch-budgets.json"));
	expect(ok).toMatchObject({ ok: true, reason: "created" });
	expect(parseOwnerFile(readFileSync(join(ok.dir, ".owner"), "utf8"))).toMatchObject({ budget: 1000 });
	for (const [name, budgetBytes] of [["zero", 0], ["negative", -5], ["fraction", 10.5], ["nan", Number.NaN]] as const) {
		const bad = createScratch(`bad-${name}`, root, deps({ liveness: live }), { budgetBytes }, false, join(root, "scratch-budgets.json"));
		expect(bad, name).toMatchObject({ ok: false, reason: "budget-invalid" });
		expect(existsSync(join(root, "var", "agent-tmp", `bad-${name}.${process.pid}`))).toBe(false);
	}
	expect(parseOwnerFile("pid=1\nlabel=x\nrepo=/r\ncreated=2026-10-19T00:00:00Z\nbudget=0")).toBeNull();
	expect(parseOwnerFile("pid=1\nlabel=x\nrepo=/r\ncreated=2026-10-19T00:00:00Z\nbudget=100")).toMatchObject({ budget: 100 });
});

test("release --bin throwaway records the bin with no reference, and the release still moves the dir to quarantine", () => {
	const { dir, root, home } = fixture(ownerText(process.pid));
	expect(releaseScratch(dir, home, deps(), { bin: "throwaway" })).toMatchObject({ ok: true, changed: true });
	expect(readFileSync(join(dir, ".omp-kit-release"), "utf8")).toContain("bin=throwaway\n");
	const logged = readFileSync(reapLogPath(home), "utf8").split("\n").filter((line) => line !== "").map((line) => JSON.parse(line) as { event: string; bin?: string });
	expect(logged.filter((event) => event.event === "release").map((event) => event.bin)).toEqual(["throwaway"]);
	expect(inspectOne(dir, root, deps())).toMatchObject({ action: "QUARANTINE", reason: "owner-released-would-quarantine" });
});

// The production release and expiry consumers must reopen the entire retained artifact.
test("release --bin evidence or promote needs a destination that proves the content arrived", () => {
	const projectDir = ownedTmp("bins-repo", { root: scratchParent }).path;
	const remoteDir = ownedTmp("bins-remote", { root: scratchParent }).path;
	cleanup.push(projectDir, remoteDir);
	const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
	const git = (...args: string[]) => Bun.spawnSync(["git", "-C", projectDir, "-c", "user.email=t@t", "-c", "user.name=t", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args], { stdout: "pipe", stderr: "pipe", env: gitEnv });
	expect(Bun.spawnSync(["git", "init", "-q", "--bare", remoteDir], { env: gitEnv }).exitCode).toBe(0);
	expect(git("init", "-q", "-b", "main").exitCode).toBe(0);
	mkdirSync(join(projectDir, "docs"));
	writeFileSync(join(projectDir, "docs", "tracked.md"), "evidence\n");
	writeFileSync(join(projectDir, "docs", "untracked.md"), "loose\n");
	expect(git("add", "docs/tracked.md").exitCode).toBe(0);
	expect(git("commit", "-q", "-m", "init").exitCode).toBe(0);
	expect(git("remote", "add", "origin", remoteDir).exitCode).toBe(0);
	expect(git("push", "-q", "-u", "origin", "main").exitCode).toBe(0);
	const realRun: ScratchRunner = (args, opts) => args[0] === "env" ? defaultRunner(args, opts) : clearRun(args);
	const real = deps({ run: realRun });
	const owner = `pid=${process.pid}\nlabel=work\nrepo=${projectDir}\ncreated=${CREATED}\n`;
	const scratchWith = (text: string) => { const f = fixture(owner); writeFileSync(join(f.dir, "run.out"), text); return f; };
	const attempt = (opts: Parameters<typeof releaseScratch>[3], run: Partial<InspectDeps> = {}, text = "measured\n") => {
		const f = scratchWith(text);
		return { f, result: releaseScratch(f.dir, f.home, { ...real, ...run }, opts) };
	};
	const refused: [string, Parameters<typeof releaseScratch>[3], string][] = [
		["no reference", { bin: "evidence" }, "ref-required"],
		["a malformed reference", { bin: "evidence", ref: "docs/tracked.md" }, "ref-invalid"],
		["a reference with whitespace", { bin: "promote", ref: "file:docs/a b.md" }, "ref-invalid"],
		["a file outside the repo", { bin: "evidence", ref: "file:../../etc/hosts" }, "ref-outside-repo"],
		["a missing file", { bin: "evidence", ref: "file:docs/nope.md" }, "ref-missing"],
		["an untracked file", { bin: "evidence", ref: "file:docs/untracked.md" }, "ref-not-tracked"],
		["planted: a pushed file unrelated to the content", { bin: "evidence", ref: "file:docs/tracked.md" }, "ref-transfer-unproven"],
		["a reference on a throwaway", { bin: "throwaway", ref: "file:docs/tracked.md" }, "throwaway-takes-no-ref"],
		["a hold at release", { bin: "hold", ref: "bead:ompkit-1" }, "hold-is-declared-at-creation"],
		["a reference with no bin", { ref: "file:docs/tracked.md" }, "ref-without-bin"],
	];
	for (const [name, opts, reason] of refused) {
		const { f, result } = attempt(opts);
		expect({ name, ...result }).toMatchObject({ name, ok: false, changed: false, reason });
		expect(existsSync(join(f.dir, ".omp-kit-release"))).toBe(false);
	}
	const first = scratchWith("measured run A\n");
	const receipt = join(projectDir, "docs", "receipt.md");
	writeFileSync(receipt, `run A summary\nscratch-sha256:${scratchContent(first.dir)!.digest}\n`);
	const cite = () => releaseScratch(first.dir, first.home, real, { bin: "evidence", ref: "file:docs/receipt.md" });
	expect(cite()).toMatchObject({ ok: false, reason: "ref-not-tracked" });
	expect(git("add", "docs/receipt.md").exitCode).toBe(0);
	expect(cite()).toMatchObject({ ok: false, reason: "ref-uncommitted" });
	expect(git("commit", "-q", "-m", "receipt").exitCode).toBe(0);
	expect(cite()).toMatchObject({ ok: false, reason: "ref-unpushed" });
	expect(git("push", "-q").exitCode).toBe(0);
	expect(cite()).toMatchObject({ ok: false, changed: false, reason: "ref-transfer-unproven" });
	expect(existsSync(join(first.dir, ".omp-kit-release"))).toBe(false);

	const copy = join(projectDir, "docs", "retained");
	mkdirSync(join(copy, "nested"), { recursive: true });
	writeFileSync(join(copy, "run.out"), "measured run A\n");
	const binary = Buffer.from([0, 13, 128, 255]);
	const changedBinary = Buffer.from([0, 13, 128, 254]);
	writeFileSync(join(copy, "nested", "sample.bin"), binary);
	symlinkSync("nested/sample.bin", join(copy, "readback"));
	expect(git("add", "docs/retained").exitCode).toBe(0);
	expect(git("commit", "-q", "-m", "complete artifact").exitCode).toBe(0);
	expect(git("push", "-q").exitCode).toBe(0);
	const realTree = () => {
		const f = scratchWith("measured run A\n");
		mkdirSync(join(f.dir, "nested"));
		writeFileSync(join(f.dir, "nested", "sample.bin"), binary);
		symlinkSync("nested/sample.bin", join(f.dir, "readback"));
		return f;
	};
	const expiredAt = new Date(NOW - 365 * 86_400_000);
	const ref = { bin: "evidence", ref: "file:docs/retained" } as const;
	for (const state of ["partial", "wrong", "missing", "alias", "alternates", "late-rewrite", "complete"] as const) {
		const f = realTree();
		const shortcut = releaseScratch(f.dir, f.home, real, { ...ref, ref: "file:docs/retained/run.out" });
		expect(shortcut).toMatchObject({ ok: false, changed: false, reason: "ref-transfer-unproven" });
		expect(releaseScratch(f.dir, f.home, real, ref)).toMatchObject({ ok: true, reason: "owner-released" });
		const ownerBefore = readFileSync(join(f.dir, ".owner"), "utf8");
		const markerBefore = readFileSync(join(f.dir, ".omp-kit-release"), "utf8");
		const identity = lstatSync(f.dir);
		const quarantine = quarantineDir(f.home);
		mkdirSync(quarantine, { mode: 0o700 });
		const expired = join(quarantine, quarantineEntryFor("work", expiredAt));
		renameSync(f.dir, expired);
		const item = join(copy, "nested", "sample.bin");
		if (state === "partial") renameSync(item, join(projectDir, "moved.bin"));
		if (state === "wrong") writeFileSync(item, changedBinary);
		if (state === "missing") renameSync(copy, join(projectDir, "missing-copy"));
		if (state === "alias") {
			renameSync(copy, join(projectDir, "missing-copy"));
			symlinkSync(join(projectDir, "missing-copy"), copy);
		}
		const borrowedStores = state === "alternates" ? [
			{ path: join(projectDir, ".git", "objects"), borrowed: join(expired, "borrowed-local") },
			{ path: join(remoteDir, "objects"), borrowed: join(expired, "borrowed-remote") },
		] : [];
		if (state === "alternates") {
			// Both Git repositories can still return the blob, but their only object stores and the
			// working copy would disappear with the staged source. Git readability alone is not retention.
			renameSync(copy, join(expired, "borrowed-working"));
			for (const { path, borrowed } of borrowedStores) {
				renameSync(path, borrowed);
				mkdirSync(join(path, "info"), { recursive: true });
				writeFileSync(join(path, "info", "alternates"), `${borrowed}\n`);
			}
			const local = git("cat-file", "blob", "HEAD:docs/retained/nested/sample.bin");
			const remote = git(`--git-dir=${remoteDir}`, "cat-file", "blob", "refs/heads/main:docs/retained/nested/sample.bin");
			for (const readable of [local, remote]) {
				expect(readable.exitCode).toBe(0);
				expect(readable.stdout).toEqual(binary);
			}
		}
		let rewroteStaged = false;
		const run: ScratchRunner = (args, opts) => {
			if (state === "late-rewrite" && !rewroteStaged && args[0] === "lsof") {
				const staged = readdirSync(quarantine).find(name => name.startsWith(".omp-kit-retiring-"));
				if (staged !== undefined) {
					writeFileSync(join(quarantine, staged, "nested", "sample.bin"), changedBinary);
					rewroteStaged = true;
				}
			}
			return realRun(args, opts);
		};
		const rows = applyQuarantineExpiry(f.home, { ...real, run, home: f.home, lsofSnapshot: new Set() });
		if (state === "late-rewrite") {
			expect(rewroteStaged).toBe(true);
			expect(readFileSync(item)).toEqual(binary);
			expect(readFileSync(reapLogPath(f.home), "utf8")).not.toContain('"event":"delete-quarantined"');
		}
		if (state === "complete") {
			expect(rows.find(row => row.dir === expired)).toMatchObject({ action: "DELETE", reason: "quarantine-expired-owner-released" });
			expect(existsSync(expired)).toBe(false);
			expect(readFileSync(item)).toEqual(binary);
			expect(readFileSync(join(copy, "readback"))).toEqual(binary);
		} else {
			const reason = state === "missing" || state === "alternates" ? "ref-missing"
				: state === "alias" ? "ref-outside-repo" : "ref-transfer-unproven";
			expect(rows.find(row => row.dir === expired)).toMatchObject({ action: "SKIP", reason });
			expect(lstatSync(expired)).toMatchObject({ dev: identity.dev, ino: identity.ino });
			expect(readFileSync(join(expired, ".owner"), "utf8")).toBe(ownerBefore);
			expect(readFileSync(join(expired, ".omp-kit-release"), "utf8")).toBe(markerBefore);
			expect(readFileSync(join(expired, "nested", "sample.bin"))).toEqual(state === "late-rewrite" ? changedBinary : binary);
		}
		if (state === "partial") renameSync(join(projectDir, "moved.bin"), item);
		if (state === "wrong") writeFileSync(item, binary);
		if (state === "alias") unlinkSync(copy);
		if (state === "missing" || state === "alias") renameSync(join(projectDir, "missing-copy"), copy);
		if (state === "alternates") {
			expect(readFileSync(join(expired, "borrowed-working", "nested", "sample.bin"))).toEqual(binary);
			renameSync(join(expired, "borrowed-working"), copy);
			for (const { path, borrowed } of borrowedStores) {
				renameSync(path, `${borrowed}-pointer`);
				renameSync(borrowed, path);
			}
		}
	}
	const singleton = attempt({ bin: "promote", ref: "file:docs/retained/run.out" }, {}, "measured run A\n");
	expect(singleton.result).toMatchObject({ ok: true, reason: "owner-released" });
	const dangling = realTree();
	const escaped = join(projectDir, "docs", "unsafe");
	mkdirSync(join(escaped, "nested"), { recursive: true });
	writeFileSync(join(escaped, "run.out"), "measured run A\n");
	writeFileSync(join(escaped, "nested", "sample.bin"), binary);
	symlinkSync("nested/sample.bin", join(escaped, "readback"));
	// Identical link text is not enough: both links point back into the retiring source's bytes.
	const sourceTarget = join(dangling.dir, "nested", "sample.bin");
	symlinkSync(sourceTarget, join(dangling.dir, "not-retained"));
	symlinkSync(sourceTarget, join(escaped, "not-retained"));
	expect(git("add", "docs/unsafe").exitCode).toBe(0);
	expect(git("commit", "-qm", "retain dangling external link").exitCode).toBe(0);
	expect(git("push", "-q").exitCode).toBe(0);
	expect(readFileSync(join(escaped, "not-retained"))).toEqual(binary);
	expect(releaseScratch(dangling.dir, dangling.home, real, { ...ref, ref: "file:docs/unsafe" }))
		.toMatchObject({ ok: false, changed: false, reason: "ref-transfer-unproven",
			detail: expect.stringContaining('"not-retained" links outside the complete retained tree') });
	expect(existsSync(join(dangling.dir, ".omp-kit-release"))).toBe(false);
	expect(readFileSync(sourceTarget)).toEqual(binary);
	for (const root of [dangling.dir, escaped]) {
		const link = join(root, "not-retained");
		unlinkSync(link);
		symlinkSync("nested/absent.bin", link);
	}
	expect(git("add", "docs/unsafe").exitCode).toBe(0);
	expect(git("commit", "-qm", "retain an unresolved relative link").exitCode).toBe(0);
	expect(git("push", "-q").exitCode).toBe(0);
	expect(releaseScratch(dangling.dir, dangling.home, real, { ...ref, ref: "file:docs/unsafe" }))
		.toMatchObject({ ok: false, changed: false, reason: "ref-transfer-unproven",
			detail: expect.stringContaining('"not-retained" links outside the complete retained tree or to missing bytes') });
	expect(existsSync(join(dangling.dir, ".omp-kit-release"))).toBe(false);
	expect(git("config", "ovnfs.checkout", "transient-retained-field").exitCode).toBe(0);
	expect(releaseScratch(dangling.dir, dangling.home, real, { ...ref, ref: "file:docs/unsafe" }))
		.toMatchObject({ ok: false, changed: false, reason: "ref-outside-repo" });
}, fixtureDeadlineS(40) * 1000);

test("TRANSFERCOPY1: a bead digest citation cannot authorize a release of the only retained bytes", () => {
	for (const bin of ["evidence", "promote"] as const) {
		const owner = ownerText(process.pid, `bin=${bin}\nbead=ompkit-transfercopy1-t6npx\n`);
		const { dir, home } = fixture(owner);
		const output = join(dir, "run.out");
		const marker = join(dir, ".omp-kit-release");
		const artifact = Buffer.from([0, 255, 42, 0, 14]);
		writeFileSync(output, artifact);
		const identity = lstatSync(dir);
		const digest = scratchContent(dir)!.digest;
		const run: ScratchRunner = (args) => args[0] === "br"
			? { code: 0, stdout: JSON.stringify([{ id: "ompkit-transfercopy1-t6npx", comments: [{ text: `scratch-sha256:${digest}` }] }]), stderr: "" }
			: clearRun(args);
		const receipt = releaseScratch(dir, home, deps({ run }), { bin, ref: "bead:ompkit-transfercopy1-t6npx" });
		expect(receipt).toMatchObject({ ok: false, changed: false, reason: "ref-transfer-unproven" });
		expect(existsSync(marker)).toBe(false);
		expect(lstatSync(dir)).toMatchObject({ dev: identity.dev, ino: identity.ino });
		expect(readFileSync(join(dir, ".owner"), "utf8")).toBe(owner);
		expect(readFileSync(output)).toEqual(artifact);
	}
});

test("TRANSFERCOPY1: omitting a bin or passing throwaway cannot release declared evidence, promote or hold", () => {
	for (const [bin, extra] of [["evidence", ""], ["promote", ""], ["hold", "expires=2026-10-19T00:00:00Z\n"]] as const) {
		for (const opts of [{}, { bin: "throwaway" }] as const) {
			const owner = ownerText(process.pid, `bin=${bin}\nbead=ompkit-transfercopy1-t6npx\n${extra}`);
			const { dir, home } = fixture(owner);
			const output = join(dir, "run.out");
			writeFileSync(output, "only bytes");
			const identity = lstatSync(dir);
			expect(releaseScratch(dir, home, deps(), opts)).toMatchObject({ ok: false, changed: false });
			expect(existsSync(join(dir, ".omp-kit-release"))).toBe(false);
			expect(lstatSync(dir)).toMatchObject({ dev: identity.dev, ino: identity.ino });
			expect(readFileSync(join(dir, ".owner"), "utf8")).toBe(owner);
			expect(readFileSync(output, "utf8")).toBe("only bytes");
		}
	}
});

test("TRANSFERCOPY1: expiry retains an old marker backed only by a citation or with a drifted owner", () => {
	const releasedAt = new Date(NOW - 365 * 86_400_000);
	for (const drifted of [false, true]) {
		const owner = ownerText(process.pid, "bin=evidence\nbead=ompkit-transfercopy1-t6npx\n");
		const { dir, home } = fixture(owner);
		const quarantine = quarantineDir(home);
		mkdirSync(join(quarantine, ".."), { mode: 0o700 });
		mkdirSync(quarantine, { mode: 0o700 });
		const target = join(quarantine, quarantineEntryFor("work", releasedAt));
		const before = lstatSync(dir);
		const marker = `version=1\nowner_sha256=${createHash("sha256").update(owner).digest("hex")}\ndevice=${before.dev}\ninode=${before.ino}\nreleased_at=${releasedAt.toISOString()}\nbin=evidence\nref=bead:ompkit-transfercopy1-t6npx\n`;
		const ownerAtExpiry = drifted ? owner.replace(`pid=${process.pid}`, "pid=123") : owner;
		writeFileSync(join(dir, ".owner"), ownerAtExpiry);
		writeFileSync(join(dir, ".omp-kit-release"), marker);
		writeFileSync(join(dir, "result.bin"), Buffer.from([255, 0, 13, 128]));
		renameSync(dir, target);
		const verdicts = applyQuarantineExpiry(home, { ...deps({ lsofSnapshot: new Set() }), home });
		expect(verdicts.find(row => row.dir === target)).toMatchObject({ action: "SKIP", reason: "ref-transfer-unproven" });
		expect(lstatSync(target)).toMatchObject({ dev: before.dev, ino: before.ino });
		expect(readFileSync(join(target, ".owner"), "utf8")).toBe(ownerAtExpiry);
		expect(readFileSync(join(target, ".omp-kit-release"), "utf8")).toBe(marker);
		expect(readFileSync(join(target, "result.bin"))).toEqual(Buffer.from([255, 0, 13, 128]));
	}
});

test("a legacy free-form owner cannot be binned, and a marker whose bin and reference disagree is not a release", () => {
	const legacy = fixture("work\n");
	expect(releaseScratch(legacy.dir, legacy.home, deps(), { bin: "throwaway", legacyOwner: true, reason: "operator" })).toMatchObject({ ok: false, reason: "bin-needs-structured-owner" });
	const { dir, root, home } = fixture(ownerText(process.pid));
	expect(releaseScratch(dir, home, deps(), { bin: "throwaway" }).ok).toBe(true);
	const marker = readFileSync(join(dir, ".omp-kit-release"), "utf8");
	writeFileSync(join(dir, ".omp-kit-release"), marker.replace("bin=throwaway\n", "bin=evidence\n"));
	expect(inspectOne(dir, root, deps())?.reason).not.toBe("owner-released-would-quarantine");
	writeFileSync(join(dir, ".omp-kit-release"), marker.replace("bin=throwaway\n", "bin=hold\n"));
	expect(inspectOne(dir, root, deps())?.reason).not.toBe("owner-released-would-quarantine");
	writeFileSync(join(dir, ".omp-kit-release"), marker.replace("bin=throwaway\n", "bin=evidence\nref=not a reference\n"));
	expect(inspectOne(dir, root, deps())?.reason).not.toBe("owner-released-would-quarantine");
	writeFileSync(join(dir, ".omp-kit-release"), marker.replace("bin=throwaway\n", "bin=evidence\nref=file:docs/tracked.md\n"));
	expect(inspectOne(dir, root, deps())).toMatchObject({ action: "QUARANTINE", reason: "owner-released-would-quarantine" });
});

test("scratch release rejects an unknown --bin through the real CLI before touching anything", () => {
	const env = { ...process.env, OMP_KIT_OMP_SRC_FETCH: "0" };
	const child = Bun.spawnSync([process.execPath, "run", join(repo, "src", "cli.ts"), "scratch", "release", join(scratchParent, "none.1"), "--bin", "archive", "--json"], { env, stdout: "pipe", stderr: "pipe", stdin: "ignore" });
	const out = child.stdout.toString();
	expect(out, child.stderr.toString()).toContain("SCRATCH_RELEASE_BIN_INVALID");
	expect(child.exitCode).not.toBe(0);
}, 120_000);

test("OWNERMSG1: a binned release on a one-bad-field JSON owner names the field and the accepted sets; valid legacy still releases", () => {
	const SETS = "pid,process_start,label,repo,created_at,argv0 or pid,label,repo,created";
	// Planted negative: the fleet-context form whose purpose contains a space.
	const spaced = JSON.stringify({ pid: process.pid, label: "work", repo, created: CREATED,
		purpose: "ompkit-774u.15.1 measurement scratch", bead: "ompkit-774u.15.1" });
	expect(parseOwnerFile(spaced)).toBeNull();
	expect(parseOwnerFileEx(spaced)).toMatchObject({ failure: { field: "purpose" } });
	expect(diagnoseOwnerFailure(spaced)).toContain("owner field 'purpose'");
	expect(diagnoseOwnerFailure(spaced)).toContain(SETS);
	const bad = fixture(spaced);
	const refused = releaseScratch(bad.dir, bad.home, deps(), { bin: "throwaway" });
	expect(refused).toMatchObject({ ok: false, changed: false, reason: "bin-needs-structured-owner" });
	expect(refused.detail).toContain("owner field 'purpose'");
	expect(refused.detail).toContain(SETS);
	expect(existsSync(join(bad.dir, ".omp-kit-release"))).toBe(false);
	// The no-bin refusal names the field too.
	const plain = fixture(JSON.stringify({ pid: 42, label: "w", repo, created: CREATED, purpose: "has space" }));
	const invalid = releaseScratch(plain.dir, plain.home, deps());
	expect(invalid).toMatchObject({ ok: false, reason: "owner-file-invalid" });
	expect(invalid.detail).toContain("owner field 'purpose'");
	// A valid legacy owner still releases with a bin.
	const legacy = fixture(ownerText(process.pid));
	expect(releaseScratch(legacy.dir, legacy.home, deps(), { bin: "throwaway" })).toMatchObject({ ok: true, changed: true });
	expect(diagnoseOwnerFailure(ownerText(42))).toBeNull();
});

test("LEGACYEMPTY1 a legacy release of a dir whose .owner is empty records and reads back; a second release is already-released", () => {
	// 2026-11-03 field case: an archive extracted into an owned scratch root overwrote .owner with an empty blob.
	const { dir, home } = fixture("");
	expect(releaseScratch(dir, home, deps(), { legacyOwner: true, reason: "owner clobbered by an archive extraction" })).toMatchObject({ ok: true, changed: true });
	expect(releaseScratch(dir, home, deps(), { legacyOwner: true, reason: "owner clobbered by an archive extraction" })).toMatchObject({ ok: true, changed: false, reason: "already-released" });
});

test("LEGACYEMPTY1 planted negative: an empty value for any other marker key is still rejected", () => {
	const { dir, home, root } = fixture("");
	expect(releaseScratch(dir, home, deps(), { legacyOwner: true, reason: "x" }).ok).toBe(true);
	const marker = join(dir, ".omp-kit-release");
	writeFileSync(marker, readFileSync(marker, "utf8").replace(/^owner_sha256=.*$/m, "owner_sha256="));
	expect(inspectOne(dir, root, deps())?.reason).not.toBe("owner-released-would-quarantine");
});
