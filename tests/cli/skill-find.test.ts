import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import type * as skillFind from "../../src/skill-find.ts";
import { runFixtureAsync } from "./fixture-process.ts";

// The native parent-plant runner selects the evaluator at runtime.
const {
	DISCOVERY_TTL_S, SkillFindError, SkillIndex, catalogCost, defaultCachePath, discoverViaOmp, entriesFrom, launchProfile, loadIndex, parseFrontmatter,
	parseSkillList, previewDescription, quotedPhrases, renderPlain, resetSkillFindMemory, scanRoots, tokenize,
} = await import(process.env.SKILL_FIND_MODULE ?? "../../src/skill-find.ts") as typeof skillFind;

const entry = realpathSync(resolve(import.meta.dir, "../../src/cli.ts"));
let base = "";
let skills = "";
let cache = "";
let cleanup: () => void = () => {};

function skill(name: string, description: string, frontmatterExtra = "", body = `# ${name}\n`): void {
	mkdirSync(join(skills, name), { recursive: true });
	writeFileSync(join(skills, name, "SKILL.md"), `---\nname: ${name}\ndescription: ${JSON.stringify(description)}\n${frontmatterExtra}---\n${body}`);
}

beforeEach(() => {
	const tmp = ownedTmp("skill-find");
	cleanup = tmp.cleanup;
	base = realpathSync(tmp.path);
	skills = join(base, "skills");
	cache = join(base, "cache", "index.json");
	mkdirSync(skills, { recursive: true });
	resetSkillFindMemory();
	skill("ab-test-setup", "Use for 'design an A/B test', 'sample size', 'experiment plan'. Offline two-arm sizing.");
	skill("ovnfs", "Isolated copy-on-write checkouts of any folder or git repository. Use when you need a second copy of a folder.");
	skill("regex-engineering", "Fix cubic-time regex, ReDoS, Unicode boundaries, or engine compilers.");
	skill("zeststream-tmp", "Use when writing /tmp, mktemp, TMPDIR, scratch dir, scripts, prompts, reclaiming disk");
	skill("sbh", "Disk full, low space, ballast, pressure level, or stale artifact reclaim");
});
afterEach(() => cleanup());

test("tokenizing folds plurals and gerunds, drops stop words and one-letter noise", () => {
	expect(tokenize("Testing the tests: A/B experiments")).toEqual(["test", "test", "experiment"]);
	expect(tokenize("ReDoS and Unicode boundaries")).toEqual(["redo", "unicode", "boundary"]);
});

test("quoted trigger phrases are extracted from single, double and curly quotes", () => {
	expect(quotedPhrases(`Use for 'design an A/B test', "set up split test" and \u201cplan an experiment\u201d.`))
		.toEqual(["design an A/B test", "set up split test", "plan an experiment"]);
	expect(quotedPhrases("no quotes at all")).toEqual([]);
});

test("frontmatter reads hide flags and trigger lists, and survives invalid YAML", () => {
	expect(parseFrontmatter("---\nname: a\ndescription: d\nhide: true\n---\n").hide).toBe(true);
	expect(parseFrontmatter("---\nname: a\ndisable-model-invocation: true\n---\n").hide).toBe(true);
	expect(parseFrontmatter("---\nname: a\ntriggers:\n  - one thing\n  - two thing\n---\n").phrases).toEqual(["one thing", "two thing"]);
	const broken = parseFrontmatter("---\nname: a\ndescription: has: colon: [unclosed\nhide: true\n---\n");
	expect(broken.hide).toBe(true);
	expect(parseFrontmatter("no frontmatter here").hide).toBe(false);
});

test("ranks the skill whose own words the task uses first, with uri and a strong verdict", () => {
	const { entries } = entriesFrom(scanRoots([skills]));
	const index = new SkillIndex(entries);
	const result = index.search("isolated checkout of a git repository");
	expect(result.hits[0]?.name).toBe("ovnfs");
	expect(result.hits[0]?.uri).toBe("skill://ovnfs");
	expect(result.strong).toBe(true);
	expect(index.search("design an A/B test with a sample size").hits[0]?.name).toBe("ab-test-setup");
	expect(index.search("my disk is full and low on space").hits[0]?.name).toBe("sbh");
	expect(index.search("catastrophic backtracking regex", 1).hits).toHaveLength(1);
});

test("a query no skill covers says no strong match instead of promoting a lexical accident", () => {
	const { entries } = entriesFrom(scanRoots([skills]));
	const result = new SkillIndex(entries).search("tune a piano string tension");
	expect(result.strong).toBe(false);
	expect(renderPlain(result, { skills: 5, source: "rebuilt", reason: "no-cache", age_s: 0, stale: false, excluded_hidden: 0 })).toContain("no strong match");
	expect(new SkillIndex(entries).search("zzzqqq xxyyzz").hits).toEqual([]);
});

test("author-hidden skills never enter the index; they are counted", () => {
	skill("grill-me", "Interview me relentlessly about a plan", "disable-model-invocation: true\n");
	skill("secret-manual", "Manual only", "hide: true\n");
	const { entries, excludedHidden } = entriesFrom(scanRoots([skills]));
	expect(entries.map(item => item.name)).not.toContain("grill-me");
	expect(entries.map(item => item.name)).not.toContain("secret-manual");
	expect(excludedHidden).toBe(2);
});

test("body lead text is searchable but ranks below the description", () => {
	skill("hidden-gem", "Generic helper", "", "# Hidden Gem\nHow to reconcile quarterly ledger entries against bank statements.\n");
	const { entries } = entriesFrom(scanRoots([skills]));
	expect(new SkillIndex(entries).search("reconcile quarterly ledger bank statements").hits[0]?.name).toBe("hidden-gem");
});

test("first load builds and persists; a second process-equivalent load serves the proven cache", async () => {
	const first = await loadIndex({ roots: [skills], cachePath: cache });
	expect(first.status).toMatchObject({ source: "rebuilt", reason: "no-cache", skills: 5, stale: false });
	resetSkillFindMemory();
	const second = await loadIndex({ roots: [skills], cachePath: cache });
	expect(second.status).toMatchObject({ source: "cache", reason: "fresh", stale: false });
	const third = await loadIndex({ roots: [skills], cachePath: cache });
	expect(third.status).toMatchObject({ source: "memory", reason: "fresh" });
});

test.each(["disk", "memory"])("rejects a wrong-root hit from %s", async source => {
	const empty = join(base, "empty");
	mkdirSync(empty);
	await loadIndex({ roots: [skills], cachePath: cache });
	if (source === "disk") resetSkillFindMemory();
	await expect(loadIndex({ roots: [empty], cachePath: cache })).rejects.toMatchObject({ code: "NO_SKILLS" });
});

test("scope preserves root order but normalizes equivalent paths", async () => {
	const empty = join(base, "empty");
	mkdirSync(empty);
	await loadIndex({ roots: [skills, empty], cachePath: cache });
	const same = await loadIndex({ roots: [`${skills}/../skills`, empty], cachePath: cache });
	expect(same.status).toMatchObject({ source: "memory", reason: "fresh" });
	const reversed = await loadIndex({ roots: [empty, skills], cachePath: cache });
	expect(reversed.status).toMatchObject({ source: "rebuilt", reason: "scope" });
});

test("rejects a wrong-scope fallback after discovery fails", async () => {
	const failing = () => { throw new SkillFindError("DISCOVERY_FAILED", "unavailable"); };
	await loadIndex({ roots: [skills], cachePath: cache });
	resetSkillFindMemory();
	await expect(loadIndex({ discover: failing, cachePath: cache, refresh: true }))
		.rejects.toMatchObject({ code: "DISCOVERY_FAILED" });
});

test("rebuilds a version-one cache that did not record catalog scope", async () => {
	await loadIndex({ roots: [skills], cachePath: cache });
	const { scope: _scope, ...old } = JSON.parse(readFileSync(cache, "utf8"));
	writeFileSync(cache, JSON.stringify({ ...old, schema: 1 }));
	resetSkillFindMemory();
	const rebuilt = await loadIndex({ roots: [skills], cachePath: cache });
	expect(rebuilt.status).toMatchObject({ source: "rebuilt", reason: "no-cache" });
	expect(rebuilt.index.search("copy-on-write").hits[0]?.name).toBe("ovnfs");
});

test("native discovery cannot reuse a different home's catalog or stale fallback", async () => {
	const a = join(base, "home-a");
	const b = join(base, "home-b");
	const broken = join(base, "home-unavailable");
	for (const location of [a, b, broken]) mkdirSync(location);
	const omp = join(base, "omp-native-catalog");
	writeFileSync(omp, '#!/bin/sh\nexec /bin/cat "$HOME/catalog.json"\n');
	chmodSync(omp, 0o755);
	for (const [home, choice] of [[a, "orchard-east"], [b, "orchard-west"]] as const) {
		skill(choice, "Reconcile orchard inventory.");
		writeFileSync(join(home, "catalog.json"), JSON.stringify({
			skills: [{ name: choice, description: "Reconcile orchard inventory.",
				filePath: join(skills, choice, "SKILL.md"), source: "fixture" }],
		}));
	}
	const find = async (home: string, ...flags: string[]) => {
		const result = await runFixtureAsync([process.execPath, entry, "skills", "find", "orchard inventory",
			"--cache", cache, "--bm25", "--json", ...flags], {
			cwd: base, env: { PATH: process.env.PATH, HOME: home, TMPDIR: base, OMP_KIT_OMP: omp },
		});
		const reply = JSON.parse(Buffer.from(result.stdout).toString());
		return [result.rc, reply.data?.hits?.map((item: { name: string }) => item.name),
			reply.data?.index?.source, reply.errors?.map((error: { code: string }) => error.code)];
	};
	expect(await find(a)).toEqual([0, ["orchard-east"], "rebuilt", []]);
	expect(await find(a)).toEqual([0, ["orchard-east"], "cache", []]);
	const unavailable = await find(broken, "--refresh");
	const switched = await find(b);
	expect({ unavailable, switched }).toEqual({
		unavailable: [3, undefined, undefined, ["DISCOVERY_FAILED"]],
		switched: [0, ["orchard-west"], "rebuilt", []],
	});
});

test("ordered native config overlays cannot share a different selection's cache", async () => {
	const east = join(base, "east.yml");
	const west = join(base, "west.yml");
	const first = { cachePath: cache, argv: [], env: { PI_CONFIG_FILES: `${west}:${east}` } };
	const other = { ...first, env: { PI_CONFIG_FILES: `${east}:${west}` } };
	const catalog = scanRoots([skills]);
	const a = () => catalog.filter(row => row.name === "ovnfs");
	const b = () => catalog.filter(row => row.name === "sbh");
	await loadIndex({ ...first, discover: a });
	resetSkillFindMemory();
	expect((await loadIndex({ ...first, discover: a })).status.source).toBe("cache");
	const failing = () => { throw new SkillFindError("DISCOVERY_FAILED", "strict overlay unavailable"); };
	await expect(loadIndex({ ...other, discover: failing, refresh: true })).rejects.toMatchObject({
		code: "DISCOVERY_FAILED",
	});
	const selected = await loadIndex({ ...other, discover: b });
	expect(selected.index.search("disk full").hits.map(item => item.name)).toEqual(["sbh"]);
});

test("editing a SKILL.md rebuilds the index and the new words are findable; never served stale", async () => {
	await loadIndex({ roots: [skills], cachePath: cache });
	skill("sbh", "Ballast files for the zebra migration herd tracker");
	const future = new Date(Date.now() + 5000);
	utimesSync(join(skills, "sbh", "SKILL.md"), future, future);
	const { index, status } = await loadIndex({ roots: [skills], cachePath: cache });
	expect(status).toMatchObject({ source: "rebuilt", reason: "changed" });
	expect(index.search("zebra migration herd").hits[0]?.name).toBe("sbh");
});

test("a size change alone, with an identical mtime, is still detected", async () => {
	await loadIndex({ roots: [skills], cachePath: cache });
	const file = join(skills, "regex-engineering", "SKILL.md");
	const before = Bun.file(file).lastModified;
	skill("regex-engineering", "Fix cubic-time regex, ReDoS, Unicode boundaries, or engine compilers, plus lookbehind quirks.");
	utimesSync(file, new Date(before), new Date(before));
	expect((await loadIndex({ roots: [skills], cachePath: cache })).status.reason).toBe("changed");
});

test("adding or removing a skill directory is detected through the root signature", async () => {
	const stamp = new Date(1_000_000);
	utimesSync(skills, stamp, stamp);
	await loadIndex({ roots: [skills], cachePath: cache });
	skill("new-skill", "Brand new capability for gardening schedules");
	utimesSync(skills, stamp, stamp);
	const added = await loadIndex({ roots: [skills], cachePath: cache });
	expect(added.status).toMatchObject({ source: "rebuilt", reason: "changed", skills: 6 });
	expect(added.index.search("gardening schedules").hits[0]?.name).toBe("new-skill");
	unlinkSync(join(skills, "new-skill", "SKILL.md"));
	const removed = await loadIndex({ roots: [skills], cachePath: cache });
	expect(removed.status).toMatchObject({ source: "rebuilt", reason: "changed", skills: 5 });
});

test("a discovery older than the TTL is redone even when no file changed", async () => {
	let now = 1_000_000;
	await loadIndex({ roots: [skills], cachePath: cache, now: () => now });
	now += DISCOVERY_TTL_S * 1000 - 1;
	expect((await loadIndex({ roots: [skills], cachePath: cache, now: () => now })).status.reason).toBe("fresh");
	now += 2;
	expect((await loadIndex({ roots: [skills], cachePath: cache, now: () => now })).status).toMatchObject({ source: "rebuilt", reason: "ttl" });
});

test("--refresh forces a rebuild; a corrupt cache is rebuilt, not trusted", async () => {
	await loadIndex({ roots: [skills], cachePath: cache });
	expect((await loadIndex({ roots: [skills], cachePath: cache, refresh: true })).status).toMatchObject({ source: "rebuilt", reason: "forced" });
	resetSkillFindMemory();
	writeFileSync(cache, "{not json");
	expect((await loadIndex({ roots: [skills], cachePath: cache })).status).toMatchObject({ source: "rebuilt", reason: "no-cache" });
});

test("SKILLFINDROOTSTAMP1: live discovery failing serves the cache but says so; with no cache it refuses", async () => {
	const failing = () => { throw new SkillFindError("DISCOVERY_FAILED", "omp is on fire"); };
	await expect(loadIndex({ discover: failing, cachePath: cache })).rejects.toMatchObject({ code: "DISCOVERY_FAILED" });
	const stamp = new Date(1_000_000);
	utimesSync(skills, stamp, stamp);
	await loadIndex({ discover: () => scanRoots([skills]), cachePath: cache });
	expect((await loadIndex({ discover: failing, cachePath: cache })).status)
		.toMatchObject({ source: "memory", reason: "fresh", stale: false });
	skill("late", "Added after the cache", "");
	utimesSync(skills, stamp, stamp);
	expect(statSync(skills).mtimeMs).toBe(stamp.getTime());
	expect(scanRoots([skills]).map(item => item.name)).toContain("late");
	for (const source of ["memory", "cache"]) {
		if (source === "cache") resetSkillFindMemory();
		const stale = await loadIndex({ discover: failing, cachePath: cache });
		expect(stale.status).toMatchObject({ source, stale: true, reason: "discovery-failed" });
		expect(stale.status.warning).toContain("omp is on fire");
		expect(renderPlain(stale.index.search("sample size"), stale.status)).toContain("index STALE");
	}
});

test("a timestamp-only cache is available as stale fallback, then replaced by live discovery", async () => {
	const options = { roots: [skills], cachePath: cache };
	await loadIndex(options);
	const legacy = JSON.parse(readFileSync(cache, "utf8"));
	legacy.roots[skills] = statSync(skills).mtimeMs;
	writeFileSync(cache, JSON.stringify(legacy));
	resetSkillFindMemory();
	const failing = () => { throw new SkillFindError("DISCOVERY_FAILED", "unavailable"); };
	const fallback = await loadIndex({ ...options, discover: failing });
	expect(fallback.status).toMatchObject({ source: "cache", reason: "discovery-failed", stale: true, skills: 5 });
	expect(fallback.index.search("copy-on-write").hits[0]?.name).toBe("ovnfs");
	expect((await loadIndex(options)).status).toMatchObject({ source: "rebuilt", reason: "changed", stale: false });
});

test("omp skill list JSON is parsed strictly and run through a bounded child", async () => {
	const rows = [{ name: "ovnfs", description: "d", filePath: join(skills, "ovnfs", "SKILL.md"), baseDir: join(skills, "ovnfs"), source: "agents:user", hide: false },
		{ name: "bad", description: "x", filePath: "relative/path", source: "s", hide: false }];
	expect(parseSkillList(JSON.stringify({ skills: rows })).map(item => item.name)).toEqual(["ovnfs"]);
	expect(() => parseSkillList("nope")).toThrow(SkillFindError);
	expect(() => parseSkillList(JSON.stringify({ skills: "x" }))).toThrow(SkillFindError);
	const fake = join(base, "omp-fake");
	writeFileSync(fake, `#!/bin/sh\nprintf '%s' '${JSON.stringify({ skills: rows })}'\n`);
	chmodSync(fake, 0o755);
	expect((await discoverViaOmp({ ...process.env, OMP_KIT_OMP: fake }, base)).map(item => item.name)).toEqual(["ovnfs"]);
	const broken = join(base, "omp-broken");
	writeFileSync(broken, "#!/bin/sh\nexit 3\n");
	chmodSync(broken, 0o755);
	await expect(discoverViaOmp({ ...process.env, OMP_KIT_OMP: broken }, base)).rejects.toMatchObject({ code: "DISCOVERY_FAILED" });
});

test("the cache is keyed by the launch profile", () => {
	expect(launchProfile({ OMP_PROFILE: "claude" }, [])).toBe("claude");
	expect(launchProfile({}, ["omp", "--profile", "codex", "x"])).toBe("codex");
	expect(launchProfile({}, ["omp", "--profile=muse"])).toBe("muse");
	expect(launchProfile({}, ["omp", "--profile", "../evil"])).toBeNull();
	expect(launchProfile({}, [])).toBeNull();
	expect(defaultCachePath({ XDG_CACHE_HOME: "/x" }, "claude")).toBe("/x/omp-kit/skill-find/index-v2-claude.json");
	expect(defaultCachePath({ XDG_CACHE_HOME: "/x" })).toBe("/x/omp-kit/skill-find/index-v2-default.json");
});

test("catalog cost reproduces OMP's 100-character preview rule", () => {
	expect(previewDescription("short one")).toBe("short one");
	const long = "First sentence that is comfortably longer than forty characters. Then a second sentence that runs on and on and on.";
	expect(previewDescription(long)).toBe("First sentence that is comfortably longer than forty characters.");
	const spaceFree = `${"word ".repeat(30)}`;
	expect(previewDescription(spaceFree).endsWith("…")).toBe(true);
	expect(previewDescription(spaceFree).length).toBeLessThanOrEqual(100);
	const rows = [{ name: "a", description: "x" }, { name: "bb", description: "yy" }];
	expect(catalogCost(rows)).toEqual({ skills: 2, bytes: "- a: x\n".length + "- bb: yy\n".length, tokens_est: Math.round(("- a: x\n".length + "- bb: yy\n".length) / 3.5) });
	expect(catalogCost(rows, new Set(["a"])).skills).toBe(1);
});

test("omp-kit skills find answers through the registered command, in plain text and JSON", async () => {
	const env = { ...process.env, HOME: base, XDG_STATE_HOME: join(base, "state"), XDG_CACHE_HOME: join(base, "xdg-cache"), OLLAMA_HOST: "127.0.0.1:1" };
	const json = await runFixtureAsync([process.execPath, entry, "skills", "find", "scratch", "dir", "TMPDIR", "--root", skills, "--cache", cache, "--json"], { cwd: base, env });
	expect(json.rc).toBe(0);
	const envelope = JSON.parse(Buffer.from(json.stdout).toString());
	expect(envelope.data.hits[0]).toMatchObject({ name: "zeststream-tmp", uri: "skill://zeststream-tmp" });
	expect(envelope.data.index).toMatchObject({ skills: 5, stale: false });
	const plain = await runFixtureAsync([process.execPath, entry, "skills", "find", "isolated", "checkout", "--root", skills, "--cache", cache, "--limit", "1"], { cwd: base, env });
	expect(plain.rc).toBe(0);
	expect(Buffer.from(plain.stdout).toString()).toContain("skill://ovnfs");
	const refused = await runFixtureAsync([process.execPath, entry, "skills", "find", "x", "--root", skills, "--cache", cache, "--json"], { cwd: base, env });
	expect(refused.rc).toBe(2);
	const bad = await runFixtureAsync([process.execPath, entry, "skills", "find", "abc", "--limit", "99", "--root", skills, "--cache", cache, "--json"], { cwd: base, env });
	expect(bad.rc).toBe(2);
});

function plantSkill(root: string, name: string, description: string, frontmatterExtra = ""): void {
	const dir = join(root, name);
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, "SKILL.md"), `---\nname: ${name}\ndescription: ${JSON.stringify(description)}\n${frontmatterExtra}---\n`);
}

test("control: distinct physical roots index independently and unavailable roots behave as before", async () => {
	const east = join(base, "control-east");
	const west = join(base, "control-west");
	const missing = join(base, "control-missing");
	plantSkill(east, "shared-name", "Reconcile orchard inventory east ledger.");
	plantSkill(west, "shared-name", "Reconcile orchard inventory west ledger.");
	plantSkill(west, "west-only", "Reconcile orchard inventory west ledger.");
	const lone = scanRoots([east]);
	expect(lone.map(item => item.name)).toEqual(["shared-name"]);
	const both = scanRoots([east, west]);
	expect(both.map(item => item.filePath)).toEqual([
		join(east, "shared-name", "SKILL.md"),
		join(west, "shared-name", "SKILL.md"),
		join(west, "west-only", "SKILL.md"),
	]);
	expect(scanRoots([missing, east])).toEqual(lone);
	await expect(loadIndex({ roots: [missing], cachePath: join(base, "control-missing.json") }))
		.rejects.toMatchObject({ code: "NO_SKILLS" });
	const single = await loadIndex({ roots: [east], cachePath: join(base, "control-single.json") });
	const withMissing = await loadIndex({ roots: [east, missing], cachePath: join(base, "control-east-missing.json") });
	expect(withMissing.status.skills).toBe(single.status.skills);
	expect(withMissing.index.search("orchard inventory", 5).hits).toEqual(single.index.search("orchard inventory", 5).hits);
	const distinct = await loadIndex({ roots: [east, west], cachePath: join(base, "control-both.json") });
	expect(distinct.status.skills).toBe(3);
	expect(distinct.index.entries.map(entry => entry.name)).toEqual(["shared-name", "shared-name", "west-only"]);
});

test("aliased physical skill roots index and rank as the single-root control", async () => {
	const real = join(base, "alias-real");
	const alias = join(base, "alias-link");
	for (const name of ["alpha", "bravo", "charlie", "delta", "echo"]) {
		plantSkill(real, name, "Reconcile orchard inventory ledger.");
	}
	symlinkSync(real, alias, "dir");
	const query = "orchard inventory ledger";
	const single = await loadIndex({ roots: [real], cachePath: join(base, "alias-single.json") });
	const paired = await loadIndex({ roots: [real, alias], cachePath: join(base, "alias-pair.json") });
	const singleResult = single.index.search(query, 5);
	const pairedResult = paired.index.search(query, 5);
	expect(single.status.skills).toBe(5);
	expect(paired.status.skills).toBe(single.status.skills);
	expect(pairedResult.hits).toEqual(singleResult.hits);
	expect(pairedResult.hits.map(hit => hit.name)).toEqual(["alpha", "bravo", "charlie", "delta", "echo"]);
	expect(new Set(pairedResult.hits.map(hit => hit.name)).size).toBe(pairedResult.hits.length);
	expect(paired.index.entries.map(entry => entry.file)).toEqual(single.index.entries.map(entry => entry.file));
	const cli = async (roots: string[], index: string) => {
		const result = await runFixtureAsync([process.execPath, entry, "skills", "find", query,
			...roots.flatMap(root => ["--root", root]), "--cache", index, "--bm25", "--json"], {
			cwd: base, env: { PATH: process.env.PATH, HOME: base, TMPDIR: base },
		});
		const reply = JSON.parse(Buffer.from(result.stdout).toString());
		return [result.rc, reply.data?.index?.skills, reply.data?.hits?.map((item: { name: string }) => item.name)];
	};
	const expected = [0, 5, ["alpha", "bravo", "charlie", "delta", "echo"]];
	expect(await cli([real], join(base, "alias-cli-single.json"))).toEqual(expected);
	expect(await cli([real, alias], join(base, "alias-cli-pair.json"))).toEqual(expected);
});

test("explicit root alias does not add a second ranked copy and retarget invalidates the cache", async () => {
	const real = join(base, "retarget-real");
	const other = join(base, "retarget-other");
	const alias = join(base, "retarget-link");
	const names = ["alpha", "bravo", "charlie", "delta", "echo"];
	for (const root of [real, other]) for (const name of names) plantSkill(root, name, "Reconcile orchard inventory ledger.");
	const stamp = new Date(1_000_000);
	utimesSync(real, stamp, stamp);
	utimesSync(other, stamp, stamp);
	symlinkSync(real, alias, "dir");
	const single = await loadIndex({ roots: [real], cachePath: join(base, "retarget-single.json") });
	const cachePath = join(base, "retarget-pair.json");
	const paired = await loadIndex({ roots: [real, alias], cachePath });
	expect(single.status.skills).toBe(5);
	expect(paired.status.skills).toBe(5);
	expect(paired.index.entries.map(entry => entry.file)).toEqual(single.index.entries.map(entry => entry.file));
	const warm = async () => {
		resetSkillFindMemory();
		return loadIndex({ roots: [real, alias], cachePath });
	};
	expect((await warm()).status).toMatchObject({ source: "cache", reason: "fresh", skills: 5 });
	// Same names and root mtime in a second physical root: only the physical identity of the target changes.
	unlinkSync(alias);
	symlinkSync(other, alias, "dir");
	const retargeted = await warm();
	expect(retargeted.status).toMatchObject({ source: "rebuilt", reason: "changed", skills: 10 });
	const files = retargeted.index.entries.map(entry => entry.file);
	expect(files.filter(file => file.startsWith(real))).toEqual(names.map(name => join(real, name, "SKILL.md")));
	expect(files.filter(file => file.startsWith(alias))).toEqual(names.map(name => join(alias, name, "SKILL.md")));
	// Retarget back: the alias coalesces again and the first-root paths return.
	unlinkSync(alias);
	symlinkSync(real, alias, "dir");
	const restored = await warm();
	expect(restored.status).toMatchObject({ source: "rebuilt", reason: "changed", skills: 5 });
	expect(restored.index.entries.map(entry => entry.file)).toEqual(single.index.entries.map(entry => entry.file));
});

test("explicit missing root keeps the healthy cache warm and invalidates when it appears", async () => {
	const east = join(base, "missing-east");
	const absent = join(base, "missing-absent");
	const cachePath = join(base, "missing-root.json");
	plantSkill(east, "orchard-east", "Reconcile orchard inventory.");
	const roots = [east, absent];
	const first = await loadIndex({ roots, cachePath });
	expect(first.status).toMatchObject({ source: "rebuilt", reason: "no-cache", skills: 1 });
	resetSkillFindMemory();
	const warm = await loadIndex({ roots, cachePath });
	expect(warm.status).toMatchObject({ source: "cache", reason: "fresh", skills: 1, stale: false });
	plantSkill(absent, "orchard-west", "Reconcile orchard inventory.");
	const appeared = await loadIndex({ roots, cachePath });
	expect(appeared.status).toMatchObject({ source: "rebuilt", reason: "changed", skills: 2 });
	expect(appeared.index.search("orchard inventory", 5).hits.map(hit => hit.name).sort()).toEqual(["orchard-east", "orchard-west"]);
});

test("old-shape warm cache missing an explicit root stamp rebuilds instead of serving stale", async () => {
	const east = join(base, "oldshape-east");
	const west = join(base, "oldshape-west");
	const alias = join(base, "oldshape-alias");
	for (const [root, name] of [[east, "orchard-east"], [west, "orchard-west"]] as const) {
		const dir = join(root, "orchard");
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, "SKILL.md"), `---\nname: ${name}\ndescription: Reconcile orchard inventory.\n---\n`);
	}
	const stamp = new Date(1_000_000);
	utimesSync(east, stamp, stamp);
	utimesSync(west, stamp, stamp);
	symlinkSync(east, alias, "dir");
	const cachePath = join(base, "oldshape.json");
	const roots = [east, alias];
	const cold = await loadIndex({ roots, cachePath });
	expect(cold.status).toMatchObject({ source: "rebuilt", reason: "no-cache", skills: 1 });
	// A cache from before explicit spellings were stamped records only the root inferred from the entries.
	const oldShape = JSON.parse(readFileSync(cachePath, "utf8"));
	expect(Object.hasOwn(oldShape.roots, east)).toBe(true);
	expect(Object.hasOwn(oldShape.roots, alias)).toBe(true);
	delete oldShape.roots[alias];
	writeFileSync(cachePath, JSON.stringify(oldShape));
	resetSkillFindMemory();
	unlinkSync(alias);
	symlinkSync(west, alias, "dir");
	const rebuilt = await loadIndex({ roots, cachePath });
	expect(rebuilt.status).toMatchObject({ source: "rebuilt", reason: "no-cache", skills: 2 });
	expect(rebuilt.index.entries.map(entry => entry.name).sort()).toEqual(["orchard-east", "orchard-west"]);
	resetSkillFindMemory();
	const warm = await loadIndex({ roots, cachePath });
	expect(warm.status).toMatchObject({ source: "cache", reason: "fresh", skills: 2 });
});

test("six-arm CLI control isolates disjoint and empty explicit roots", async () => {
	const east = join(base, "east");
	const west = join(base, "west");
	const empty = join(base, "empty");
	mkdirSync(empty);
	for (const [root, name] of [[east, "orchard-east"], [west, "orchard-west"]]) {
		const dir = join(root, name);
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, "SKILL.md"), `---\nname: ${name}\ndescription: Reconcile orchard inventory.\n---\n`);
	}
	const find = async (root: string, index: string) => {
		const result = await runFixtureAsync([process.execPath, entry, "skills", "find", "orchard inventory",
			"--root", root, "--cache", index, "--bm25", "--json"], {
			cwd: base, env: { PATH: process.env.PATH, HOME: base, TMPDIR: base },
		});
		const reply = JSON.parse(Buffer.from(result.stdout).toString());
		return [result.rc, reply.data?.hits?.map((item: { name: string }) => item.name),
			reply.data?.index?.source, reply.errors?.map((error: { code: string }) => error.code)];
	};
	const actual = {
		coldEast: await find(east, cache),
		warmEast: await find(east, cache),
		switchWest: await find(west, cache),
		coldWest: await find(west, join(base, "west.json")),
		switchEmpty: await find(empty, cache),
		coldEmpty: await find(empty, join(base, "empty.json")),
	};
	expect(actual).toEqual({
		coldEast: [0, ["orchard-east"], "rebuilt", []],
		warmEast: [0, ["orchard-east"], "cache", []],
		switchWest: [0, ["orchard-west"], "rebuilt", []],
		coldWest: [0, ["orchard-west"], "rebuilt", []],
		switchEmpty: [3, undefined, undefined, ["NO_SKILLS"]],
		coldEmpty: [3, undefined, undefined, ["NO_SKILLS"]],
	});
});
