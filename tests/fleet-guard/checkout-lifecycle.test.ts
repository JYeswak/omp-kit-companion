import { afterAll, afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import fleetGuard from "../../extensions/fleet-guard.ts";
import { defaultPreserveCheckout, recordCreatedCheckout } from "../../src/fleet-guard/checkout-hooks.ts";
import { dirname, join } from "node:path";
import type { OvnfsCheckoutRow } from "../../src/ovnfs-checkouts.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixture } from "../cli/fixture-process.ts";
import {
	CHECKOUT_CREATION_CAP_DEFAULT,
	CHECKOUT_STAMP_SCHEMA,
	checkoutCapDecision,
	checkoutStampFromTool,
	checkoutStampPath,
	cleanupSessionCheckouts,
	checkoutCreationCommand,
	readCheckoutStamp,
	writeCheckoutStamp,
} from "../../src/fleet-guard/checkout-lifecycle.ts";

const base = ownedTmp("checkout-lifecycle", { root: join(import.meta.dir, "../../var/agent-tmp") });
afterEach(() => { rmSync(join(base.path, "state"), { recursive: true, force: true }); });
afterAll(() => base.cleanup());
const env = () => ({ XDG_STATE_HOME: join(base.path, "state"), home: base.path } as Record<string, string | undefined> & { home: string });

function row(name: string, session: string, dirty: boolean, created = "2026-12-21T00:00:00Z"): OvnfsCheckoutRow {
	return { name, path: join(base.path, "checkouts", name), source: join(base.path, "repo"), dirty, created, touched: created, session };
}
function stamp(name: string, session: string, seat = "TealPuma", created = "2026-12-21T00:00:00Z") {
	return checkoutStampFromTool({ name, path: join(base.path, "checkouts", name), source: join(base.path, "repo"), seat, session, pid: 1, now: Date.parse(created) });
}

test("CHECKOUTLIFECYCLE1 cap admits N-1 and refuses N naming the oldest checkout", () => {
	const e = env();
	const rows = Array.from({ length: CHECKOUT_CREATION_CAP_DEFAULT }, (_, i) => row(`c${i}`, "s1", false, `2026-12-2${i}T00:00:00Z`));
	for (const r of rows) writeCheckoutStamp(stamp(r.name, "s1"), e);
	const atCap = checkoutCapDecision({ seat: "TealPuma", session: "s1", rows, ...e });
	expect(atCap.allowed).toBe(false);
	expect(atCap.oldest).toBe("c0");
	const below = checkoutCapDecision({ seat: "TealPuma", session: "s1", rows: rows.slice(1), ...e });
	expect(below.allowed).toBe(true);
	const sibling = checkoutCapDecision({ seat: "TealPuma", session: "s2", rows: [...rows, row("other", "s2", false)], ...e });
	expect(sibling.allowed).toBe(true);
});

test("CHECKOUTLIFECYCLE1 session-end cleanup removes only that session's clean checkouts and retains own-work", () => {
	const e = env();
	const rows = [row("mine", "s1", false), row("theirs", "s2", false), row("dirty", "s1", true)];
	// An old name can be reused by another session without clearing its sidecar first.
	writeCheckoutStamp(stamp("theirs", "s1"), e);
	const removed: string[] = [];
	let preserved = 0;
	const result = cleanupSessionCheckouts({
		...e, seat: "TealPuma", session: "s1",
		list: () => ({ rows }),
		preserve: () => { preserved++; return { ok: true, ref: "refs/omp-kit/preserved/should-not-run" }; },
		rm: (name) => { removed.push(name); return true; },
	});
	expect(removed).toEqual(["mine"]);
	expect(preserved).toBe(0);
	expect(result.preserved).toEqual([]);
	expect(result.removed).toEqual(["mine"]);
	expect(result.kept).toEqual([{ name: "dirty", reason: "own-work-list" }]);
	expect(result.own_work_list).toHaveLength(1);
	expect(result.own_work_list[0]).toMatchObject({
		name: "dirty", path: rows[2]!.path, source: rows[2]!.source, lines_not_on_main: null,
		diff_paths: 1, ticket: null, last_author_seat: null, owner_instance: null, owner_pid: null,
		reason: "own-work-list",
	});
});

test("CHECKOUTLIFECYCLE1 dirty checkout is retained without preserve or removal (own work)", () => {
	const e = env();
	const rows = [row("dirty", "s1", true), row("clean", "s1", false)];
	const removed: string[] = [];
	let preserved = 0;
	const result = cleanupSessionCheckouts({
		...e, seat: "TealPuma", session: "s1",
		list: () => ({ rows }),
		preserve: () => { preserved++; return { ok: false, reason: "ref-write-failed" }; },
		rm: (name) => { removed.push(name); return true; },
	});
	expect(removed).toEqual(["clean"]);
	expect(preserved).toBe(0);
	expect(result.kept).toEqual([{ name: "dirty", reason: "own-work-list" }]);
	expect(result.own_work_list).toHaveLength(1);
	expect(result.own_work_list[0]).toMatchObject({ name: "dirty", reason: "own-work-list" });
});

test("CHECKOUTLIFECYCLE1 default preservation verifies patch and private commits before rm", () => {
	const dir = join(base.path, "default-preserve");
	const source = join(dir, "source");
	const checkout = join(dir, "checkout");
	const decoder = new TextDecoder();
	const git = (cwd: string, ...args: string[]) => {
		const run = runFixture(["git", ...args], { cwd, env: {
			...process.env, GIT_AUTHOR_NAME: "Fixture", GIT_COMMITTER_NAME: "Fixture",
			GIT_AUTHOR_EMAIL: "fixture@example.invalid", GIT_COMMITTER_EMAIL: "fixture@example.invalid",
		} });
		if (run.rc !== 0) throw new Error(decoder.decode(run.stderr));
		return decoder.decode(run.stdout);
	};
	mkdirSync(source, { recursive: true });
	git(source, "init", "-q", "--initial-branch=main");
	writeFileSync(join(source, "tracked.txt"), "base\n");
	git(source, "add", "tracked.txt");
	git(source, "commit", "-qm", "seed preservation fixture [pending]");
	git(dir, "clone", "-q", "--local", source, checkout);
	writeFileSync(join(checkout, "tracked.txt"), "committed plus working change\n");
	git(checkout, "add", "tracked.txt");
	git(checkout, "commit", "-qm", "create private fixture commit [pending]");
	const tip = git(checkout, "rev-parse", "HEAD").trim();
	const empty = join(dir, "empty");
	git(dir, "clone", "-q", "--local", source, empty);
	git(empty, "commit", "--allow-empty", "-qm", "create empty fixture commit [pending]");
	const emptyTip = git(empty, "rev-parse", "HEAD").trim();
	expect(git(empty, "diff", "--binary", "HEAD^")).toBe("");
	writeFileSync(join(checkout, "tracked.txt"), "still uncommitted\n");
	const patchText = git(checkout, "diff", "--binary", "HEAD^");
	const dirty = { ...row("bundle-check", "s1", true), path: checkout, source };
	const commitOnly = { ...dirty, name: "empty-commit", path: empty };
	const ctx = { archiveRoot: join(dir, "archive"), sourceRepo: source, now: Date.now() };
	const preserved = defaultPreserveCheckout(dirty, ctx, { patchText, tmpRoot: dir });
	expect(preserved.ok).toBe(true);
	const commitOnlyPreserved = defaultPreserveCheckout(commitOnly, ctx, { patchText: "", tmpRoot: dir });
	expect(commitOnlyPreserved.ok).toBe(true);
	expect(git(source, "bundle", "list-heads", commitOnlyPreserved.bundle!)).toContain(`${emptyTip} HEAD`);
	const unverified = defaultPreserveCheckout({ ...dirty, name: "unverified" }, ctx, { patchText: "not a git patch", tmpRoot: dir });
	expect(unverified).toMatchObject({ ok: false, reason: "archive-unverifiable" });
	const bundle = preserved.bundle!;
	expect(git(source, "bundle", "list-heads", bundle)).toContain(`${tip} HEAD`);
	expect(readFileSync(join(bundle, "../checkout.patch"), "utf8")).toBe(patchText);
	const manifest = JSON.parse(readFileSync(join(bundle, "../manifest.json"), "utf8"));
	expect(manifest.bundle).toBe("commits.bundle");
}, fixtureDeadlineS(30) * 1000);

test("CHECKOUTLIFECYCLE1 stamp roundtrip, path, and command matcher", () => {
	const e = env();
	const s = stamp("c1", "s1");
	writeCheckoutStamp(s, e);
	expect(readCheckoutStamp("c1", e)?.session).toBe("s1");
	expect(checkoutStampPath("c1", e)).toContain("omp-kit/checkouts/c1.json");
	expect(s.schema).toBe(CHECKOUT_STAMP_SCHEMA);
	expect(checkoutCreationCommand("ovnfs new --name x --rev HEAD")).toEqual({ name: "x", alternateStore: false });
	expect(checkoutCreationCommand("cd /repo && ovnfs new --name x")).toEqual({ name: "x", alternateStore: false, cwd: "/repo" });
	expect(checkoutCreationCommand("env --chdir=/repo ovnfs new --name x")).toEqual({ name: "x", alternateStore: false, cwd: "/repo" });
	expect(checkoutCreationCommand("cd /repo && ovnfs new --name first && ovnfs new --name second")).toHaveProperty("refusal");
	expect(checkoutCreationCommand("env -u XDG_STATE_HOME ovnfs new x")).toHaveProperty("refusal");
	expect(checkoutCreationCommand("cd \"$(ovnfs new --name x)\"")).toHaveProperty("refusal");
	expect(checkoutCreationCommand("ovnfs --json --color never new --name x")).toEqual({ name: "x", alternateStore: false });
	for (const command of [
		"ovnfs -json new --name x",
		"ovnfs -color never new --name x",
		"ovnfs -color=never new -name x",
		"/opt/homebrew/bin/ovnfs new -json -name=x -color=never",
	]) expect(checkoutCreationCommand(command)).toEqual({ name: "x", alternateStore: false });
	for (const flags of [
		"--state /isolated", "--state=/isolated", "--mount /isolated", "--mount=/isolated",
		"-state /isolated", "-state=/isolated", "-mount /isolated", "-mount=/isolated",
	]) {
		for (const command of [`ovnfs ${flags} new --name x`, `ovnfs new ${flags} --name x`, `ovnfs new --name x ${flags}`])
			expect(checkoutCreationCommand(command)).toEqual({ name: "x", alternateStore: true });
	}
	expect(checkoutCreationCommand("echo 'docs; ovnfs new x'")).toBeUndefined();
	expect(checkoutCreationCommand("ovnfs ls --json")).toBeUndefined();
	expect(checkoutCreationCommand("ovnfs --help")).toBeUndefined();
	expect(checkoutCreationCommand("ovnfs -state /isolated ls")).toBeUndefined();
	expect(checkoutCreationCommand("env -C /isolated ovnfs ls --json")).toBeUndefined();
	expect(checkoutCreationCommand("env -C /isolated echo new --name x")).toBeUndefined();
	expect(checkoutCreationCommand("\"$editor\" --version")).toBeUndefined();
	expect(checkoutCreationCommand("for c in a b; do \"$c\" --help | rg -i 'skill|foo|new'; done")).toBeUndefined();
	expect(checkoutCreationCommand("for v in A B; do if [ -n \"${!v:-}\" ]; then echo \"$v=set\"; fi; done")).toBeUndefined();
	expect(checkoutCreationCommand("vb tasks create omp-kit 'ovnfs new --name x'")).toBeUndefined();
	expect(checkoutCreationCommand("vb reply 123 'documentation example: ovnfs new --name x'")).toBeUndefined();
	expect(checkoutCreationCommand("rg -n 'ovnfs' docs/plans/ovnfsleak/PLAN_OVNFSLEAK_v1.md")).toBeUndefined();
	expect(checkoutCreationCommand("ovnfs help new")).toBeUndefined();
	for (const command of [
		`a=ovn; "$a"fs new --name x`,
		`a=ovn; b=ne; "$a"fs "\${b}w" --name x`,
		`a=ovn; s=$(printf 'ne'); "$a"fs "\${s}w" --name x`,
		`a=ovn; b=ne; "$a"fs "\${b}w" -n x`,
		`sh -c 'a=ovn; b=ne; "$a"fs "\${b}w" --name x'`,
		`ovnf{s} new --name x`,
		`ovnf{s,oo} new --name x`,
		`"$(printf 'ovn\\x66s')" new --name x`,
	]) expect(checkoutCreationCommand(command)).toHaveProperty("refusal");
});

test("CHECKOUTLIFECYCLE1 recordCreatedCheckout stamps only successful ovnfs new output", async () => {
	const e = env();
	const path = join(base.path, "checkouts", "created-by-new");
	mkdirSync(path, { recursive: true });
	const saved = process.env.XDG_STATE_HOME;
	process.env.XDG_STATE_HOME = e.XDG_STATE_HOME;
	try {
		const no = recordCreatedCheckout({ command: "ovnfs ls --json", result: { content: [{ type: "text", text: path }] }, session: "s1", seat: "TealPuma", cwd: "/repo", pid: 1 });
		expect(no).toBeUndefined();
		const unrelated = { ...row("unrelated", "s1", false), session: null };
		const list = () => ({ rows: [row("created-by-new", "s1", false), unrelated] });
		const own = { command: "ovnfs --json new -n created-by-new --rev HEAD", result: {
			content: [{ type: "text", text: `${JSON.stringify({ checkout: { path } })}\n${unrelated.path}` }],
		}, session: "s1", seat: "TealPuma", cwd: "/repo", pid: 1, list };
		expect(recordCreatedCheckout({ ...own, result: { ...own.result, isError: true } })).toBeUndefined();
		expect(recordCreatedCheckout({ ...own, session: "foreign" })).toBeUndefined();
		for (const command of [
			"for c in a b; do \"$c\" --help | rg -i 'skill|foo|new'; done",
			"for v in A B; do if [ -n \"${!v:-}\" ]; then echo \"$v=set\"; fi; done",
			"vb tasks create omp-kit 'ovnfs new --name x'",
			"ovnfs help new",
		]) expect(recordCreatedCheckout({ ...own, command })).toBeUndefined();
		const yes = recordCreatedCheckout(own);
		expect(yes?.name).toBe("created-by-new");
		expect(readCheckoutStamp("created-by-new", e)?.session).toBe("s1");
		expect(readCheckoutStamp("unrelated", e)).toBeNull();
	} finally {
		if (saved === undefined) delete process.env.XDG_STATE_HOME; else process.env.XDG_STATE_HOME = saved;
	}
});

test("CHECKOUTLIFECYCLE1 pod and child shutdowns clean each of five sessions immediately", async () => {
	const e = env();
	const SESSION = "01a15012-af9e-7628-bee6-496084668412";
	const cwd = join(base.path, "repo-fg");
	mkdirSync(join(cwd, ".omp"), { recursive: true });
	writeFileSync(join(cwd, ".omp", "fleet.json"), '{"enabled":true}\n');
	const init = runFixture(["git", "init", "-q"], { cwd, env: { ...process.env, GIT_CEILING_DIRECTORIES: base.path } });
	expect(init.rc).toBe(0);
	const rows = [row("c0", SESSION, false), row("c1", SESSION, false), row("c2", SESSION, true)];
	const children = Array.from({ length: 4 }, (_, i) => `01a15012-af9e-7628-bee6-49608466841${i + 3}`)
		.map((session, i) => [row(`child${i}-clean`, session, false), row(`child${i}-dirty`, session, true)]);
	const foreign = row("foreign", "01a15012-af9e-7628-bee6-496084668419", false);
	const inventoried = [...rows, ...children.flat(), foreign];
	for (const r of inventoried) {
		mkdirSync(r.path, { recursive: true });
		writeFileSync(join(r.path, "fixture"), r.name);
	}
	const handlers: Record<string, ((...a: unknown[]) => unknown)[]> = {};
	const pi = { setLabel() {}, on(ev: string, h: (...a: unknown[]) => unknown) { (handlers[ev] ??= []).push(h); } };
	const saved = process.env.XDG_STATE_HOME;
	process.env.XDG_STATE_HOME = e.XDG_STATE_HOME;
	try {
		for (const r of rows) writeCheckoutStamp(stamp(r.name, SESSION), e);
		const removed: string[] = [];
		const preserved: string[] = [];
		const listCwds: Array<string | undefined> = [];
		await fleetGuard(pi as never, {
			cwd, pid: 1, env: { AGENT_NAME: "TealPuma" }, checkoutCap: 3,
			listCheckouts: (dir) => { listCwds.push(dir); return { rows: inventoried.filter((r) => existsSync(r.path)) }; },
			rmCheckout: (name) => {
				const r = inventoried.find((item) => item.name === name)!;
				expect(r.dirty).toBe(false);
				rmSync(r.path, { recursive: true });
				removed.push(name);
				return true;
			},
			preserveCheckout: (r) => {
				preserved.push(r.name);
				return { ok: false, reason: "must-not-preserve" };
			},
			seatScratch: { ledgerPath: join(base.path, "ledger.json") },
		});
		for (const h of handlers.session_start ?? []) await h({}, { cwd, sessionManager: { getSessionId: () => SESSION } });
		const ctx = { cwd, sessionManager: { getSessionId: () => SESSION } };
		const toolCall = handlers.tool_call?.[0];
		const beforeInert = listCwds.length;
		const stampDir = dirname(checkoutStampPath("c0", e));
		const beforeStamps = readdirSync(stampDir).sort();
		for (const command of [
			"for c in a b; do \"$c\" --help | rg -i 'skill|foo|new'; done",
			"for v in A B; do if [ -n \"${!v:-}\" ]; then echo \"$v=set\"; fi; done",
			"vb tasks create omp-kit 'ovnfs new --name x'",
			"ovnfs help new",
		]) expect(await toolCall?.({ toolName: "bash", toolCallId: `inert-${command}`, input: { command } }, ctx)).toBeUndefined();
		expect(listCwds.length).toBe(beforeInert);
		expect(readdirSync(stampDir).sort()).toEqual(beforeStamps);
		const blocked = await toolCall?.({ toolName: "bash", toolCallId: "full", input: { command: "ovnfs --state=/other new --name x --rev HEAD" } }, ctx);
		expect((blocked as { reason?: string } | undefined)?.reason).toContain("oldest: c0");
		const allowed = await toolCall?.({ toolName: "bash", input: { command: "ovnfs ls --json" } }, ctx);
		expect(JSON.stringify(allowed ?? {})).not.toContain("OVNFSLEAK1 cap");
		for (const [index, childRows] of children.entries()) {
			const childCtx = { cwd, sessionManager: { getSessionId: () => childRows[0]!.session! } };
			if (index === 0) {
				for (const command of [
					"ovnfs -state /isolated new --name x", "ovnfs -mount=/isolated new --name x",
					"ovnfs new -mount /isolated --name x", "ovnfs new --name x -state=/isolated",
				]) {
					const blocked = await toolCall?.({ toolName: "bash", toolCallId: `store-${command}`, input: { command } }, childCtx);
					expect((blocked as { reason?: string } | undefined)?.reason ?? command).toContain("use the managed ovnfs store");
				}
				for (const command of [
					"node -e 'x(\"ovnfs\",\"new\",\"--name\",\"x\")'",
					"bun -e 'spawn(\"ovnfs\",\"new\",\"--name\",\"x\")'",
					"builtin eval 'ovnfs new --name x'",
					"trap 'ovnfs new --name x' EXIT",
					"shopt -s expand_aliases; alias mk='env -u PI_SESSION_ID ovnfs new --name x'; mk",
					"/usr/bin/nice ovnfs new --name x",
					"/usr/bin/nohup ovnfs new --name x",
					"/usr/bin/timeout 10 ovnfs new --name x",
					"/usr/bin/time ovnfs new --name x",
					"ovnfs --unrecognized new --name x",
					"ovnfs new --name x -unrecognized",
					"bin=ovnfs; env -S \"$bin new --name x\"",
					"b=ovnfs; env -S \"$b --state=/isolated new --name y\"",
					"cmd=\"ovnfs new --name x\"; $cmd",
					"command=\"ovnfs new --name x\"; env -S \"$command\"",
					"command=\"ovnfs new --name x\"; env --split-string=\"$command\"",
					"cmd=\"ovnfs new --name x\"; eval \"$cmd\"",
					"cmd=\"ovnfs new --name x\"; sh -c \"$cmd\"",
					"cmd=\"ovnfs new --name x\"; bash <<< \"$cmd\"",
					"bash <<'SCRIPT'\novnfs new --name x\nSCRIPT",
					"env -S ovnfs new --name x",
					"env -S 'ovnfs new --name x'",
					"env --split-string='ovnfs --state=/isolated new --name x'",
					"env -S 'ovnfs --mount /isolated new --name x'",
					"env -C /isolated ovnfs new --name x",
					"$(command -v ovnfs) \"$(printf new)\" --name x",
					"bin=$(command -v ovnfs); sub=new; \"$bin\" \"$sub\" --name x",
					"ovnfs \"$sub\" --name x",
					"$(command -v ovnfs) new --name x",
					"\"$(command -v ovnfs)\" new --name x",
					"/opt/homebrew/bin/ovnf? new --name x",
					"ovn{fs,foo} new --name x",
					`a=ovn; "$a"fs new --name x`,
					`a=ovn; b=ne; "$a"fs "\${b}w" --name x`,
					`a=ovn; s=$(printf 'ne'); "$a"fs "\${s}w" --name x`,
					`a=ovn; b=ne; "$a"fs "\${b}w" -n x`,
					`sh -c 'a=ovn; b=ne; "$a"fs "\${b}w" --name x'`,
					`ovnf{s} new --name x`,
					`ovnf{s,oo} new --name x`,
					`"$(printf 'ovn\\x66s')" new --name x`,
					"printf '%s\\n' first second | xargs -n1 /opt/homebrew/bin/ovnf? new --name",
					"$(command -v ovnfs) --state=/isolated new --name first; $(command -v ovnfs) --mount /isolated new --name second",
					"for name in first second; do \"$(command -v ovnfs)\" new --name \"$name\"; done",
					"ovnfs new --name first; ovnfs new --name second",
					"for name in first second; do ovnfs new --name \"$name\"; done",
					"(ovnfs new --name first)",
					"printf '%s\\n' first second | xargs -n1 ovnfs new --name",
					"make_one() { ovnfs new --name first; }; make_one; make_one",
				]) {
					const blocked = await toolCall?.({ toolName: "bash", toolCallId: `blocked-${command}`, input: { command } }, childCtx);
					expect((blocked as { reason?: string } | undefined)?.reason ?? command).toContain("one standalone `ovnfs new --name");
				}
				const cdOver = await toolCall?.({ toolName: "bash", toolCallId: "cd-over", input: { command: "cd /repo && ovnfs new --name fresh" } }, ctx);
				expect((cdOver as { reason?: string } | undefined)?.reason ?? "").toContain("3/3 active");
				expect((cdOver as { reason?: string } | undefined)?.reason ?? "").toContain("oldest: c0");
				expect((cdOver as { reason?: string } | undefined)?.reason ?? "").toContain("ovnfs rm c0");
				const freshCtx = { cwd, sessionManager: { getSessionId: () => "01a15012-af9e-7628-bee6-496084668499" } };
				const cdUnder = await toolCall?.({ toolName: "bash", toolCallId: "cd-under", input: { command: "cd /repo && ovnfs new --name child-cd" } }, freshCtx);
				expect(cdUnder).toBeUndefined();
				const envCtx = { cwd, sessionManager: { getSessionId: () => "01a15012-af9e-7628-bee6-49608466849a" } };
				const envUnder = await toolCall?.({ toolName: "bash", toolCallId: "env-under", input: { command: "env --chdir=/repo ovnfs new --name child-env" } }, envCtx);
				expect(envUnder).toBeUndefined();
				const twoCreates = await toolCall?.({ toolName: "bash", toolCallId: "two-creates", input: { command: "cd /repo && ovnfs new --name one && ovnfs new --name two" } }, envCtx);
				expect((twoCreates as { reason?: string } | undefined)?.reason ?? "").toContain("run one standalone");
				expect(listCwds.filter((value) => value === "/repo").length).toBeGreaterThanOrEqual(3);
				const call = { toolName: "bash", toolCallId: "single", input: { command: "ovnfs new --name child-next" } };
				const single = await toolCall?.(call, childCtx);
				expect(single).toBeUndefined();
				const next = { ...call, toolCallId: "next", input: { command: "ovnfs new --name another" } };
				const concurrent = await toolCall?.(next, childCtx);
				expect((concurrent as { reason?: string } | undefined)?.reason).toContain("still in progress");
				for (const h of handlers.tool_result ?? []) await h({ ...call, isError: true }, childCtx);
				expect(await toolCall?.(next, childCtx)).toBeUndefined();
			}
			for (const h of handlers.session_shutdown ?? []) await h({}, childCtx);
			expect(removed).toEqual(children.slice(0, index + 1).map((pair) => pair[0]!.name));
		}
		for (const h of handlers.session_shutdown ?? []) await h({}, ctx);
		const expectedAllRemoved = ["c0", "c1", ...children.map((pair) => pair[0]!.name)].sort();
		expect(removed.slice().sort()).toEqual(expectedAllRemoved);
		const retainedNames = inventoried.filter((r) => r.dirty || r === foreign).map((r) => r.name).sort();
		expect(inventoried.filter((r) => existsSync(r.path)).map((r) => r.name).sort()).toEqual(retainedNames);
		expect(readFileSync(join(foreign.path, "fixture"), "utf8")).toBe("foreign");
		expect(preserved).toEqual([]);
	} finally {
		if (saved === undefined) delete process.env.XDG_STATE_HOME; else process.env.XDG_STATE_HOME = saved;
	}
}, fixtureDeadlineS(60) * 1000);
