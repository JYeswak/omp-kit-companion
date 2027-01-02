import { afterAll, expect, spyOn, test } from "bun:test";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import { cpSync, chmodSync, existsSync, mkdirSync, readFileSync, readlinkSync, renameSync, statSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { convergeCommand, convergeRepository, type ConvergeOptions, type ConvergeResult } from "../../src/converge.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { incarnationSync } from "../../src/kitlib/proc.ts";
import * as processRunner from "../../src/kitlib/run.ts";
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";

const root = resolve(import.meta.dir, "../.."), scratchRoot = join(root, "var", "agent-tmp");
mkdirSync(scratchRoot, { recursive: true });
const owned = ownedTmp("converge", { root: scratchRoot });
const scratch = owned.path;
const realGit = Bun.which("git");
if (!realGit) throw new Error("Git is required for converge integration tests");
const cleanEnv: NodeJS.ProcessEnv = {};
for (const [key, value] of Object.entries(process.env)) if (!key.startsWith("GIT_")) cleanEnv[key] = value;
cleanEnv.GIT_TERMINAL_PROMPT = "0";
cleanEnv.GIT_CEILING_DIRECTORIES = scratch;
cleanEnv.TMPDIR = scratch;
let number = 0;
type World = { bare: string; a: string; b: string; dir: string };
function git(repo: string, ...args: string[]): string {
	const p = spawnSync(realGit, ["-C", repo, ...args], { env: cleanEnv, encoding: "utf8" });
	if (p.status !== 0) throw new Error(`git ${args.join(" ")}: ${p.stderr}`);
	return p.stdout.trim();
}
function put(repo: string, path: string, value: string): void { writeFileSync(join(repo, path), value); }
function read(repo: string, path: string): string | null { return existsSync(join(repo, path)) ? readFileSync(join(repo, path), "utf8") : null; }
function local(repo: string, path: string, value: string, message = "local"): void { put(repo, path, value); git(repo, "commit", "-q", "--only", "-m", message, "--", path); }
function remote(w: World, path: string, value: string): void { put(w.b, path, value); git(w.b, "add", "--", path); git(w.b, "commit", "-q", "-m", `remote ${path}`); git(w.b, "push", "-q", "origin", "main"); }
let seed: World | undefined;
function world(): World {
	const dir = join(scratch, String(number++)); mkdirSync(dir);
	const w = { dir, bare: join(dir, "origin.git"), a: join(dir, "a"), b: join(dir, "b") };
	if (seed) {
		cpSync(seed.dir, dir, { recursive: true });
		git(w.a, "remote", "set-url", "origin", w.bare);
		git(w.b, "remote", "set-url", "origin", w.bare);
		return w;
	}
	git(dir, "init", "-q", "--bare", "-b", "main", w.bare);
	git(dir, "clone", "-q", w.bare, w.a);
	for (const path of ["f1", "f2", "f3", "f4", "gone"]) put(w.a, path, `${path} v0\n`);
	git(w.a, "config", "user.name", "converge test"); git(w.a, "config", "user.email", "converge@example.invalid"); git(w.a, "config", "core.hooksPath", "/dev/null");
	git(w.a, "add", "."); git(w.a, "commit", "-q", "-m", "base"); git(w.a, "push", "-q", "origin", "main");
	git(dir, "clone", "-q", w.bare, w.b);
	git(w.b, "config", "user.name", "converge test"); git(w.b, "config", "user.email", "converge@example.invalid"); git(w.b, "config", "core.hooksPath", "/dev/null");
	seed = w;
	return world();
}
function state(repo: string) { return [git(repo, "rev-parse", "HEAD"), git(repo, "ls-files", "-s"), git(repo, "status", "--porcelain=v1", "-uall")]; }
function apply(w: World, more: Partial<ConvergeOptions> = {}) { return convergeRepository({ repo: w.a, apply: true, ...more }); }
function diverged(): World { const w = world(); local(w.a, "f1", "mine\n"); remote(w, "f1", "theirs\n"); return w; }
function hinted(oursLonger: boolean): World {
	const w = world(); local(w.a, "f1", "v1\n"); local(w.a, "f3", "local f3\n"); remote(w, "f1", "v1\n");
	if (oursLonger) { local(w.a, "f1", "v2\n"); remote(w, "f2", "remote f2\n"); } else remote(w, "f1", "v2\n");
	return w;
}
/** Process-local command boundary fault injection: all Git operations and state are real.
 * No production hooks, module mocks, global PATH or global Git environment mutation.
 */
function raced(w: World, when: "after_hash" | "before_ref" | "after_lock_ref" | "before_push" | "before_write" | "stale_push_readback", action: string, once = true, options: Partial<ConvergeOptions> = {}): ConvergeResult {
	const bin = join(w.dir, "bin"); mkdirSync(bin);
	const marker = join(w.dir, "calls"), wrapper = join(bin, "git");
	const injection = join(bin, "inject.ts");
	const triggerCommand = when === "after_hash" ? "hash-object" : when === "before_ref" || when === "after_lock_ref" ? "update-ref" : when === "before_write" ? "cat-file" : "push";
	const after = when === "after_hash" || when === "after_lock_ref";
	const ref = when === "after_lock_ref" ? "refs/omp-kit/converge-lock" : "refs/heads/main";
	// Only the fault boundary needs a JS interpreter; every other operation is
	// still real Git and can exec directly, preserving argv, stdin and status.
	const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
	const observe = when === "stale_push_readback" ? ' || [ "$1" = push ] || [ "$3" = ls-remote ]' : "";
	writeFileSync(wrapper, `#!/bin/sh\nif [ "$3" = ${quote(triggerCommand)} ]${observe}; then exec ${quote(process.execPath)} ${quote(injection)} "$@"; fi\nexec ${quote(realGit)} "$@"\n`);
	writeFileSync(injection, `#!${process.execPath}
import {spawnSync} from 'node:child_process';
import {readFileSync,writeFileSync,existsSync,renameSync,symlinkSync} from 'node:fs';
import {join} from 'node:path';
const real=${JSON.stringify(realGit)}, a=${JSON.stringify(w.a)}, b=${JSON.stringify(w.b)}, bare=${JSON.stringify(w.bare)}, marker=${JSON.stringify(marker)};
const args=process.argv.slice(2), command=args[0]==='-C'?args[2]:args[0];
const env={...process.env}; for(const k of Object.keys(env)) if(k.startsWith('GIT_')) delete env[k]; env.GIT_TERMINAL_PROMPT='0';
function g(repo,...argv){const p=spawnSync(real,['-C',repo,...argv],{env,encoding:'utf8'}); if(p.status!==0) throw new Error(p.stderr);return p.stdout.trim();}
function put(repo,path,bytes){writeFileSync(join(repo,path),bytes);}
function local(repo,path,bytes,message='peer commit'){put(repo,path,bytes);g(repo,'commit','-q','--only','-m',message,'--',path);}
function remote(path,bytes){put(b,path,bytes);g(b,'add','--',path);g(b,'commit','-q','-m','remote race');g(b,'push','-q','origin','main');}
const trigger=command===${JSON.stringify(triggerCommand)} && (command!=='update-ref'||args.includes(${JSON.stringify(ref)})) && (command!=='cat-file'||args.includes('--filters')) && (command!=='hash-object'||args.includes('--'));
function action(){let n=existsSync(marker)?Number(readFileSync(marker,'utf8')):0;if(${once}&&n>0)return;writeFileSync(marker,String(n+1));${action}}
if(trigger&&!${after})action();
if (${when === "stale_push_readback"} && command === 'ls-remote' && existsSync(marker+'.old') && !existsSync(marker+'.stale')) {
	writeFileSync(marker+'.stale', readFileSync(marker+'.old'));
	process.stdout.write(readFileSync(marker+'.old','utf8')+'\\trefs/heads/main\\n');
	process.exit(0);
}
const p=spawnSync(real,args,{env:process.env,input:readFileSync(0)});
if(trigger&&${after}&&p.status===0)action();
process.stdout.write(p.stdout??'');process.stderr.write(p.stderr??'');process.exit(p.status??1);
`);
	chmodSync(wrapper, 0o755);
	const code = `import {convergeRepository} from ${JSON.stringify(join(root, "src/converge.ts"))}; console.log(JSON.stringify(await convergeRepository(JSON.parse(process.argv[1]))));`;
	const p = runFixture([process.execPath, "-e", code, JSON.stringify({ repo: w.a, apply: true, ...options })],
		{ cwd: root, env: { ...cleanEnv, PATH: `${bin}:${cleanEnv.PATH}` }, floor_s: 30, label: "converge race child" });
	const stdout = new TextDecoder().decode(p.stdout), stderr = new TextDecoder().decode(p.stderr);
	if (p.rc !== 0) throw new Error(`converge child failed: ${stdout}\n${stderr}`);
	return JSON.parse(stdout) as ConvergeResult;
}
afterAll(() => owned.cleanup());

test("T1 ahead-only publishes shared main", async () => { const w = world(); local(w.a, "f1", "local\n"); const r = await apply(w, { push: true }); expect(r.state).toBe("AHEAD"); expect(r.pushed).toBe(true); expect(git(w.bare, "rev-parse", "main")).toBe(git(w.a, "rev-parse", "main")); });
for (const check of ["two parents", "origin index and worktree", "peer staging", "peer dirty", "local history"] as const) test(`T2 diverged merge preserves ${check}`, async () => {
	const w = world(); remote(w, "f2", "remote\n"); local(w.a, "f1", "local\n"); put(w.a, "f3", "staged\n"); git(w.a, "add", "f3"); put(w.a, "f4", "dirty\n"); const entry = git(w.a, "ls-files", "-s", "--", "f3"), old = git(w.a, "rev-parse", "HEAD");
	const r = await apply(w); expect(r.state).toBe("MERGED");
	switch (check) {
		case "two parents": expect(git(w.a, "rev-list", "--parents", "-n", "1", "HEAD").split(" ")).toHaveLength(3); break;
		case "origin index and worktree": expect(read(w.a, "f2")).toBe("remote\n"); expect(git(w.a, "diff", "HEAD", "--", "f2")).toBe(""); expect(r.index_updated).toBe(1); break;
		case "peer staging": expect(git(w.a, "ls-files", "-s", "--", "f3")).toBe(entry); expect(git(w.a, "diff", "--cached", "--name-only")).toBe("f3"); break;
		case "peer dirty": expect(read(w.a, "f4")).toBe("dirty\n"); break;
		case "local history": expect(read(w.a, "f1")).toBe("local\n"); expect(git(w.a, "merge-base", "--is-ancestor", old, "HEAD")).toBe(""); break;
	}
});
for (const staged of [false, true]) test(staged ? "T4 staged overlap refuses without mutation" : "T3 dirty overlap refuses without mutation", async () => {
	const w = world(); remote(w, "f1", "remote\n"); put(w.a, "f1", "peer\n");
	if (staged) { git(w.a, "add", "f1"); put(w.a, "f1", "f1 v0\n"); }
	const before = state(w.a); const r = await apply(w);
	expect(r.state).toBe("REFUSED"); expect(r.conflicts).toContainEqual({ path: "f1", kind: staged ? "STAGED_OVERLAP" : "DIRTY_OVERLAP" }); expect(state(w.a)).toEqual(before); expect(read(w.a, "f1")).toBe(staged ? "f1 v0\n" : "peer\n");
});

// CONVERGEDIRTY1: the owner-resolution flags cover a dirty overlap, which otherwise has no remedy at all - the
// worktree bytes match neither side, so no owner decision could clear a shared checkout that holds one.
// The fast-forward shape is the common one: a seat is behind origin with one unrelated file edited.
test("T3b fast-forward dirty overlap: an owner theirs decision takes origin's bytes instead of refusing", async () => {
	const w = world(); remote(w, "f1", "remote\n"); put(w.a, "f1", "peer\n");
	const r = await apply(w, { resolutions: { f1: "theirs" } });
	expect(r.state).toBe("FAST_FORWARD");
	expect(r.resolutions).toEqual({ f1: "theirs" });
	// The commit carries origin's side, and so does the worktree the owner chose to overwrite.
	expect(git(w.a, "show", "HEAD:f1")).toBe("remote");
	expect(read(w.a, "f1")).toBe("remote\n");
	expect(git(w.a, "diff", "--name-only", "--", "f1")).toBe("");
	expect(r.worktree_written).toBe(1);
});
test("T3c fast-forward dirty overlap: an owner ours decision keeps the local bytes and still lands origin's change", async () => {
	const w = world(); remote(w, "f1", "remote\n"); put(w.a, "f1", "peer\n");
	const r = await apply(w, { resolutions: { f1: "ours" } });
	expect(r.state).toBe("FAST_FORWARD");
	expect(r.resolutions).toEqual({ f1: "ours" });
	// Origin's change is what lands; the decision is that the uncommitted bytes survive as an edit on top.
	expect(git(w.a, "show", "HEAD:f1")).toBe("remote");
	expect(read(w.a, "f1")).toBe("peer\n");
	expect(git(w.a, "diff", "--name-only", "--", "f1")).toBe("f1");
	expect(r.worktree_written).toBe(0);
});
test("T3d diverged dirty overlap: an owner theirs decision merges instead of refusing", async () => {
	// The shape a shared canonical checkout reaches: local main and origin both advanced, and the worktree
	// carries an unrelated uncommitted edit on a path origin changed.
	const w = world(); local(w.a, "f2", "local\n"); remote(w, "f1", "remote\n"); put(w.a, "f1", "peer\n");
	const r = await apply(w, { resolutions: { f1: "theirs" } });
	expect(r.state).toBe("MERGED");
	expect(r.resolutions).toEqual({ f1: "theirs" });
	expect(read(w.a, "f1")).toBe("remote\n");
	expect(read(w.a, "f2")).toBe("local\n");
	expect(git(w.a, "log", "-1", "--format=%B")).toContain("f1=theirs");
});
test("T3e a resolution for a path no stage consumed is still refused as unused", async () => {
	const w = world(); remote(w, "f1", "remote\n"); put(w.a, "f1", "peer\n");
	const before = state(w.a);
	// f1 is a real dirty overlap; f2 is untouched on both sides, so it can never be consumed and the refusal
	// must survive the relocation of the unused check past the worktree pass.
	const r = await apply(w, { resolutions: { f1: "theirs", f2: "theirs" } });
	expect(r.reason).toBe("RESOLUTION_UNUSED");
	expect(r.conflicts).toEqual([{ path: "f2", kind: "RESOLUTION_UNUSED" }]);
	expect(state(w.a)).toEqual(before);
});
for (const same of [true, false]) test(`T5 untracked ${same ? "identical adopted" : "different preserved"}`, async () => {
	const w = world(); remote(w, "new.txt", "remote\n"); put(w.a, "new.txt", same ? "remote\n" : "draft\n"); const before = state(w.a); const r = await apply(w);
	if (same) { expect(r.state).toBe("FAST_FORWARD"); expect(git(w.a, "status", "--porcelain", "--", "new.txt")).toBe(""); } else { expect(r.state).toBe("REFUSED"); expect(state(w.a)).toEqual(before); expect(read(w.a, "new.txt")).toBe("draft\n"); }
});
test("T6 content conflict refuses without mutation", async () => { const w = diverged(), before = state(w.a); const r = await apply(w); expect(r.reason).toBe("MERGE_CONFLICT"); expect(state(w.a)).toEqual(before); });
test("T7 upstream deletion removes clean disk and index path", async () => { const w = world(); git(w.b, "rm", "gone"); git(w.b, "commit", "-q", "-m", "delete"); git(w.b, "push", "-q", "origin", "main"); expect((await apply(w)).state).toBe("FAST_FORWARD"); expect(read(w.a, "gone")).toBeNull(); expect(git(w.a, "ls-files", "--", "gone")).toBe(""); });
test("T8 behind-only fast-forwards exactly", async () => { const w = world(); remote(w, "f2", "remote\n"); expect((await apply(w)).state).toBe("FAST_FORWARD"); expect(git(w.a, "rev-parse", "HEAD")).toBe(git(w.bare, "rev-parse", "main")); });
test("T9 push race reconverges, never force-overwrites origin", () => {
	const w = world(); local(w.a, "f1", "local\n"); const r = raced(w, "before_push", `remote('f2','raced\\n');`, true, { push: true });
	expect(r.pushed).toBe(true); expect(read(w.a, "f2")).toBe("raced\n"); expect(git(w.bare, "show", "main:f2")).toBe("raced"); expect(git(w.bare, "rev-parse", "main")).toBe(git(w.a, "rev-parse", "main")); expect(git(w.a, "merge-base", "--is-ancestor", git(w.b, "rev-parse", "HEAD"), "HEAD")).toBe("");
});
test("T10 lost CAS retry preserves a peer commit", () => { const w = world(); remote(w, "f2", "remote\n"); const r = raced(w, "before_ref", `local(a,'f3','peer\\n','peer mid-converge');`); expect(r.state).toBe("MERGED"); expect(git(w.a, "log", "--format=%s")).toContain("peer mid-converge"); expect(read(w.a, "f3")).toBe("peer\n"); expect(read(w.a, "f2")).toBe("remote\n"); });
test("T11 default reports without changing ref index or worktree", async () => { const w = world(); remote(w, "f2", "remote\n"); const before = state(w.a), index = readFileSync(join(w.a, ".git/index")); const r = await convergeRepository({ repo: w.a }); expect(r.state).toBe("FAST_FORWARD"); expect(r.applied).toBe(false); expect(state(w.a)).toEqual(before); expect(readFileSync(join(w.a, ".git/index"))).toEqual(index); expect(read(w.a, "f2")).toBe("f2 v0\n"); });
test("T12 detached main refuses", async () => { const w = world(); git(w.a, "checkout", "-q", "--detach"); expect((await apply(w)).reason).toBe("NOT_ON_MAIN"); });
for (const oursLonger of [true, false]) {
	test(`T${oursLonger ? 13 : 14} strict prefix is advisory, not an automatic resolution`, async () => { const w = hinted(oursLonger), before = state(w.a); const r = await apply(w); expect(r.reason).toBe("MERGE_CONFLICT"); expect(r.conflicts).toEqual([{ path: "f1", kind: "CONTENT_CONFLICT", class: "true_divergence", hint: oursLonger ? "theirs_behind" : "ours_behind" }]); expect(state(w.a)).toEqual(before); });
	test(`T${oursLonger ? 13 : 14} owner explicitly selects ${oursLonger ? "ours" : "theirs"}`, async () => { const w = hinted(oursLonger), selected = oursLonger ? "ours" : "theirs"; const r = await apply(w, { resolutions: { f1: selected } }); expect(r.state).toBe("MERGED"); expect(r.resolutions).toEqual({ f1: selected }); expect(read(w.a, "f1")).toBe("v2\n"); expect(git(w.a, "show", "HEAD:f1")).toBe("v2"); expect(read(w.a, "f3")).toBe("local f3\n"); });
}
test("T15 genuine divergence has no hint", async () => { const w = diverged(), before = state(w.a); const r = await apply(w); expect(r.conflicts).toEqual([{ path: "f1", kind: "CONTENT_CONFLICT", class: "true_divergence" }]); expect(state(w.a)).toEqual(before); });
for (const selected of ["ours", "theirs"] as const) test(`T15 owner ${selected} resolves actual divergence`, async () => { const w = diverged(); const r = await apply(w, { resolutions: { f1: selected } }); expect(r.state).toBe("MERGED"); expect(read(w.a, "f1")).toBe(selected === "ours" ? "mine\n" : "theirs\n"); expect(git(w.a, "log", "-1", "--format=%B")).toContain(`f1=${selected}`); });
test("T16 unused owner resolution refuses without mutation", async () => { const w = diverged(), before = state(w.a); expect((await apply(w, { resolutions: { f1: "ours", f9: "ours" } })).reason).toBe("RESOLUTION_UNUSED"); expect(state(w.a)).toEqual(before); });
for (const overlap of [true, false]) test(`T17 peer stages ${overlap ? "same" : "unrelated"} path after planning`, () => {
	const w = world(); remote(w, "f1", "remote\n"); const head = git(w.a, "rev-parse", "HEAD"), path = overlap ? "f1" : "f3";
	const r = raced(w, "after_hash", `put(a,${JSON.stringify(path)},'peer staged\\n');g(a,'add',${JSON.stringify(path)});`);
	expect(read(w.a, path)).toBe("peer staged\n"); expect(git(w.a, "show", `:${path}`)).toBe("peer staged"); expect(existsSync(join(w.a, ".git/index.lock"))).toBe(false);
	if (overlap) { expect(r.reason).toBe("INDEX_RACE"); expect(r.applied).toBe(false); expect(git(w.a, "rev-parse", "HEAD")).toBe(head); } else { expect(r.state).toBe("FAST_FORWARD"); expect(read(w.a, "f1")).toBe("remote\n"); }
});
function restored(): World { const w = world(); for (const v of ["B\n", "C\n"]) local(w.a, "f1", v); for (const v of ["B\n", "D\n", "B\n"]) remote(w, "f1", v); return w; }
test("T18 intentional origin restore is not stale and has no hint", async () => { const w = restored(), before = state(w.a); expect((await apply(w)).conflicts).toEqual([{ path: "f1", kind: "CONTENT_CONFLICT", class: "true_divergence" }]); expect(state(w.a)).toEqual(before); });
test("T18 owner theirs keeps intentional origin restore", async () => { const w = restored(); expect((await apply(w, { resolutions: { f1: "theirs" } })).state).toBe("MERGED"); expect(read(w.a, "f1")).toBe("B\n"); expect(git(w.a, "log", "-1", "--format=%B")).toContain("f1=theirs"); });
function prefix(): World { const w = world(); for (const v of ["B\n", "D\n", "C\n"]) local(w.a, "f1", v); for (const v of ["B\n", "D\n"]) remote(w, "f1", v); remote(w, "f2", "remote\n"); return w; }
test("T19 multiline strict-prefix history only hints", async () => { const w = prefix(), before = state(w.a); expect((await apply(w)).conflicts[0]?.hint).toBe("theirs_behind"); expect(state(w.a)).toEqual(before); });
test("T19 owner ours keeps newer local and unrelated origin change", async () => { const w = prefix(); expect((await apply(w, { resolutions: { f1: "ours" } })).state).toBe("MERGED"); expect(read(w.a, "f1")).toBe("C\n"); expect(git(w.a, "show", "HEAD:f1")).toBe("C"); expect(read(w.a, "f2")).toBe("remote\n"); });
test("T20 merge path history refuses without prefix hint", async () => {
	const w = world(); local(w.a, "f1", "B\n"); local(w.a, "f1", "C\n"); git(w.b, "checkout", "-q", "-b", "side"); local(w.b, "f1", "B\n", "side B"); git(w.b, "checkout", "-q", "main"); local(w.b, "f2", "remote\n", "main f2"); git(w.b, "merge", "-q", "--no-ff", "--no-edit", "side"); git(w.b, "push", "-q", "origin", "main"); const before = state(w.a); expect((await apply(w)).conflicts).toEqual([{ path: "f1", kind: "CONTENT_CONFLICT", class: "true_divergence" }]); expect(state(w.a)).toEqual(before);
});
test("T21 every lost CAS restores written entries and preserves unrelated staging", () => {
	const w = world(); remote(w, "f2", "remote\n"); const r = raced(w, "before_ref", `if(n===0){put(a,'f4','staged\\n');g(a,'add','f4');}local(a,'f3','peer '+n+'\\n','peer '+n);remote('f1','remote '+n+'\\n');`, false);
	expect(r.reason).toBe("RETRIES_EXHAUSTED"); expect(r.applied).toBe(false); expect(r.restore_skipped).toBeUndefined(); expect(git(w.a, "diff", "--cached", "--name-only", "HEAD")).toBe("f4"); expect(git(w.a, "log", "--format=%s")).not.toContain("git_converge"); expect(read(w.a, "f2")).toBe("f2 v0\n"); expect(read(w.a, "f3")).toBe("peer 2\n"); expect(existsSync(join(w.a, ".git/index.lock"))).toBe(false);
});
test("T21b rollback skips peer-restaged entry but restores other written entries", () => {
	const w = world(); put(w.b, "f1", "remote f1\n"); put(w.b, "f2", "remote f2\n"); git(w.b, "commit", "-q", "-am", "remote both"); git(w.b, "push", "-q", "origin", "main");
	const head = git(w.a, "rev-parse", "HEAD"), r = raced(w, "before_ref", `local(a,'f3','peer\\n');put(a,'f1','peer restaged\\n');g(a,'add','f1');`);
	expect(r.restore_skipped).toEqual(["f1"]); expect(r.applied).toBe(false); expect(git(w.a, "show", ":f1")).toBe("peer restaged"); expect(read(w.a, "f1")).toBe("peer restaged\n"); expect(git(w.a, "diff", "--cached", "--name-only", "HEAD")).toBe("f1"); expect(git(w.a, "diff", "--cached", "HEAD", "--", "f2")).toBe(""); expect(read(w.a, "f2")).toBe("f2 v0\n"); expect(git(w.a, "rev-parse", "HEAD^")).toBe(head);
});
test("rollback never unstages an entry a peer already committed", () => {
	const w = world(); remote(w, "f2", "remote\n"); const r = raced(w, "before_ref", `g(a,'commit','-q','-m','peer commits our staged entry');remote('f1','race '+n+'\\n');`, false);
	expect(r.restore_skipped).toContain("f2"); expect(r.applied).toBe(false); expect(git(w.a, "diff", "--cached", "HEAD", "--", "f2")).toBe(""); expect(git(w.a, "show", "HEAD:f2")).toBe("remote"); expect(read(w.a, "f2")).toBe("f2 v0\n");
});
test("push implies apply and rejected publication reports the real failure", async () => {
	const w = world(); local(w.a, "f1", "local\n"); local(w.a, "f2", "second\n");
	const before = git(w.bare, "rev-parse", "main"), head = git(w.a, "rev-parse", "main");
	const hooks = join(w.dir, "hooks"); mkdirSync(hooks); writeFileSync(join(hooks, "pre-push"), "#!/bin/sh\necho rejected >&2\nexit 7\n"); chmodSync(join(hooks, "pre-push"), 0o755); git(w.a, "config", "core.hooksPath", hooks);
	const r = await convergeRepository({ repo: w.a, push: true }); expect(r.applied).toBe(true); expect(r.pushed).toBe(false); expect(r.reason).toBe("PUSH_FAILED"); expect(r.push_error).toContain("rejected");
	expect(r.published_commits ?? 0).toBe(0); expect(git(w.bare, "rev-parse", "main")).toBe(before);
	unlinkSync(join(hooks, "pre-push"));
	const success = await convergeRepository({ repo: w.a, push: true });
	expect(success.pushed).toBe(true); expect(success.published_commits).toBe(2); expect(success.remote_after).toBe(head); expect(git(w.bare, "rev-parse", "main")).toBe(head);
});
test("one stale acknowledgement after a real push is recovered by exact remote readback, without another push", () => {
	const w = world();
	const base = git(w.bare, "rev-parse", "main");
	local(w.a, "f1", "published\n");
	const head = git(w.a, "rev-parse", "main");
	const result = raced(w, "stale_push_readback", "writeFileSync(marker+'.old',g(bare,'rev-parse','main'));", false, { push: true, pushDeadlineS: 10 });
	expect(read(w.dir, "calls.stale")).toBe(base);
	expect(read(w.dir, "calls")).toBe("1");
	expect(git(w.bare, "rev-parse", "main")).toBe(head);
	expect(result).toMatchObject({ pushed: true, remote_after: head, reason: null, published_commits: 1 });
});

test("a successful transport exit with no remote effect remains unverified", () => {
	const w = world();
	const base = git(w.bare, "rev-parse", "main");
	local(w.a, "f1", "not published\n");
	const result = raced(w, "stale_push_readback", "process.exit(0);", false, { push: true, pushDeadlineS: 10 });
	expect(read(w.dir, "calls")).toBe("1");
	expect(git(w.bare, "rev-parse", "main")).toBe(base);
	expect(result).toMatchObject({ pushed: false, remote_after: base, reason: "PUSH_UNVERIFIED" });
	expect(result.published_commits).toBeUndefined();
});

test("denied push admission does not report unpublished commits", async () => {
	const w = world(); local(w.a, "f1", "local\n");
	const before = git(w.bare, "rev-parse", "main");
	const r = await convergeRepository({ repo: w.a, push: true, beforePush: () => ({ allow: false, reason: "TEST_DENIED" }) });
	expect(r.pushed).toBe(false); expect(r.reason).toBe("TEST_DENIED"); expect(r.published_commits ?? 0).toBe(0);
	expect(git(w.bare, "rev-parse", "main")).toBe(before);
});
test("unrelated deletion, executable mode and symlink survive convergence", async () => {
	const w = world(); remote(w, "f1", "remote\n"); unlinkSync(join(w.a, "gone")); chmodSync(join(w.a, "f3"), 0o755); unlinkSync(join(w.a, "f4")); symlinkSync("f3", join(w.a, "f4")); const before = git(w.a, "ls-files", "-s", "--", "gone", "f3", "f4"); expect((await apply(w)).applied).toBe(true); expect(read(w.a, "gone")).toBeNull(); expect(readlinkSync(join(w.a, "f4"))).toBe("f3"); expect(git(w.a, "ls-files", "-s", "--", "gone", "f3", "f4")).toBe(before); expect(git(w.a, "diff", "--summary")).toContain("100644 => 100755");
});
test("remote executable and symlink additions update disk and index", async () => {
	const w = world(); put(w.b, "exec", "#!/bin/sh\nexit 0\n"); chmodSync(join(w.b, "exec"), 0o755); symlinkSync("exec", join(w.b, "link")); git(w.b, "add", "exec", "link"); git(w.b, "commit", "-q", "-m", "modes"); git(w.b, "push", "-q", "origin", "main"); expect((await apply(w)).applied).toBe(true); expect(readlinkSync(join(w.a, "link"))).toBe("exec"); expect(git(w.a, "diff", "HEAD", "--", "exec", "link")).toBe(""); expect(git(w.a, "ls-files", "-s", "--", "exec")).toStartWith("100755");
});
test("post-CAS dirty race preserves new peer bytes and reports races", () => { const w = world(); remote(w, "f1", "remote\n"); const r = raced(w, "before_ref", `put(a,'f1','peer dirty\\n');`); expect(r.applied).toBe(true); expect(r.races).toEqual(["f1"]); expect(read(w.a, "f1")).toBe("peer dirty\n"); expect(git(w.a, "show", ":f1")).toBe("remote"); });
test("live converge lock refuses rather than overwriting it", async () => { const w = world(); const lock = join(w.a, ".git/git_converge.lock"); put(w.a, ".git/git_converge.lock", String(process.pid)); expect((await apply(w)).reason).toBe("CONVERGE_BUSY"); expect(readFileSync(lock, "utf8")).toBe(String(process.pid)); });
test("CONVERGEWAIT1: a live lock released inside lockWaitMs is waited out and the converge applies", async () => {
	const w = world(); remote(w, "f1", "remote\n");
	const lock = join(w.a, ".git/git_converge.lock"); put(w.a, ".git/git_converge.lock", String(process.pid));
	// Real timer by design: converge polls the real lock file on the platform clock, so a peer releasing it
	// mid-wait is a genuine delay; the wait bound itself is the load-scaled fixture deadline.
	const release = setTimeout(() => unlinkSync(lock), 1_500);
	try {
		const r = await apply(w, { lockWaitMs: fixtureDeadlineS(10) * 1000 });
		expect(r.reason).toBeNull(); expect(r.applied).toBe(true); expect(read(w.a, "f1")).toBe("remote\n");
	} finally { clearTimeout(release); }
}, fixtureDeadlineS(20) * 1000);
const command = { name: "converge", description: "converge", usage: "converge --repo PATH", flags: [], example: "converge --repo .", runnable: true };
test("command reports usage, refused and successful exit classes", async () => {
	expect((await convergeCommand({ command, flags: new Map(), json: true, robot: false })).code).toBe(2);
	const w = world(); remote(w, "f1", "remote\n");
	const request = { command, flags: new Map<string, string | true>([["--repo", w.a]]), json: true, robot: false };
	expect((await convergeCommand(request)).code).toBe(0);
	put(w.a, "f1", "peer\n"); expect((await convergeCommand(request)).code).toBe(1);
});
test("command preserves ordered repeated owner declarations", async () => {
	const w = world(); local(w.a, "f1", "mine f1\n"); local(w.a, "f2", "mine f2\n"); remote(w, "f1", "theirs f1\n"); remote(w, "f2", "theirs f2\n");
	const result = await convergeCommand({ command, flags: new Map<string, string | true>([["--repo", w.a], ["--apply", true], ["--ours", "f2"]]), commandArgs: ["--ours", "f1", "--ours", "f2", "--theirs", "f1"], json: true, robot: false });
	expect(result.code).toBe(0); expect(read(w.a, "f1")).toBe("theirs f1\n"); expect(read(w.a, "f2")).toBe("mine f2\n");
});
function cleanTextMerge(): World {
	const w = world(), middle = Array.from({ length: 10 }, (_, i) => `unchanged ${i}\n`).join("");
	local(w.a, "f1", `first\n${middle}last\n`, "multiline baseline"); git(w.a, "push", "-q", "origin", "main"); git(w.b, "pull", "-q", "--ff-only", "origin", "main");
	local(w.a, "f1", `local first\n${middle}last\n`); remote(w, "f1", `first\n${middle}remote last\n`);
	return w;
}
test("whole-path owner gate refuses even when Git can cleanly merge disjoint hunks", async () => {
	const w = cleanTextMerge(), before = state(w.a); git(w.a, "fetch", "-q", "origin");
	const merged = git(w.a, "merge-tree", "--write-tree", "HEAD", "origin/main");
	expect(git(w.a, "show", `${merged}:f1`)).toContain("local first"); expect(git(w.a, "show", `${merged}:f1`)).toContain("remote last");
	const r = await apply(w); expect(r.reason).toBe("MERGE_CONFLICT"); expect(r.conflicts).toEqual([{ path: "f1", kind: "CONTENT_CONFLICT", class: "true_divergence" }]); expect(state(w.a)).toEqual(before);
});
for (const selected of ["ours", "theirs"] as const) test(`whole-path owner ${selected} resolves a clean textual merge`, async () => {
	const w = cleanTextMerge(), expected = git(selected === "ours" ? w.a : w.b, "show", "HEAD:f1");
	const r = await apply(w, { resolutions: { f1: selected } }); expect(r.applied).toBe(true); expect(git(w.a, "show", "HEAD:f1")).toBe(expected); expect(read(w.a, "f1")).toBe(`${expected}\n`);
});
test("command accepts attached declarations in original cross-flag order", async () => {
	const w = diverged(), r = await convergeCommand({ command, flags: new Map<string, string | true>([["--repo", w.a], ["--apply", true], ["--ours", "f1"], ["--theirs", "f1"]]), commandArgs: ["--theirs=f1", "--ours=f1"], json: true, robot: false });
	expect(r.code).toBe(0); expect(read(w.a, "f1")).toBe("mine\n");
});

function equalDualChange(): World { const w = world(); local(w.a, "f1", "same result\n", "local independent choice"); remote(w, "f1", "same result\n"); return w; }
test("equal-result independent dual changes still require their owner", async () => {
	const w = equalDualChange(), before = state(w.a), r = await apply(w);
	expect(r.reason).toBe("MERGE_CONFLICT"); expect(r.conflicts).toEqual([{ path: "f1", kind: "CONTENT_CONFLICT", class: "true_divergence" }]); expect(state(w.a)).toEqual(before);
}, fixtureDeadlineS(20) * 1000);
for (const selected of ["ours", "theirs"] as const) test(`owner ${selected} admits equal-result independent dual changes`, async () => {
	const w = equalDualChange(), r = await apply(w, { resolutions: { f1: selected } });
	expect(r.applied).toBe(true); expect(r.state).toBe("MERGED"); expect(r.resolutions).toEqual({ f1: selected }); expect(git(w.a, "rev-list", "--parents", "-n", "1", "HEAD").split(" ")).toHaveLength(3); expect(read(w.a, "f1")).toBe("same result\n");
});
function nestedChange(): World {
	const w = world(); mkdirSync(join(w.a, "dir")); put(w.a, "dir/file", "old nested\n"); git(w.a, "add", "dir/file"); git(w.a, "commit", "-q", "-m", "nested baseline"); git(w.a, "push", "-q", "origin", "main"); git(w.b, "pull", "-q", "--ff-only", "origin", "main"); remote(w, "dir/file", "new nested\n");
	mkdirSync(join(w.dir, "outside")); put(w.dir, "outside/file", "old nested\n"); return w;
}
test("symlinked parent refuses before index or main changes, preserving the external target", async () => {
	const w = nestedChange(); renameSync(join(w.a, "dir"), join(w.a, "saved-dir")); symlinkSync(join(w.dir, "outside"), join(w.a, "dir"));
	const head = git(w.a, "rev-parse", "HEAD"), index = readFileSync(join(w.a, ".git/index")), r = await apply(w);
	expect(r.reason).toBe("UNSAFE_PARENT"); expect(r.applied).toBe(false); expect(read(w.dir, "outside/file")).toBe("old nested\n"); expect(git(w.a, "rev-parse", "HEAD")).toBe(head); expect(readFileSync(join(w.a, ".git/index"))).toEqual(index);
});
for (const when of ["before_ref", "before_write"] as const) test(`parent symlink replacement ${when} never writes through to an external target`, () => {
	const w = nestedChange(), action = `renameSync(join(a,'dir'),join(a,'saved-dir'));symlinkSync(${JSON.stringify(join(w.dir, "outside"))},join(a,'dir'));`;
	const r = raced(w, when, action);
	expect(r.applied).toBe(true); expect(r.races).toEqual(["dir/file"]); expect(read(w.dir, "outside/file")).toBe("old nested\n"); expect(read(w.a, "saved-dir/file")).toBe("old nested\n"); expect(readlinkSync(join(w.a, "dir"))).toBe(join(w.dir, "outside"));
});
test("ordinary nested directories still receive their remote contents", async () => { const w = nestedChange(), r = await apply(w); expect(r.applied).toBe(true); expect(read(w.a, "dir/file")).toBe("new nested\n"); expect(git(w.a, "diff", "HEAD", "--", "dir/file")).toBe(""); });

function exitedPid(): number {
	const child = spawnSync(process.execPath, ["-e", ""], { env: cleanEnv });
	if (child.status !== 0 || !child.pid) throw new Error("Unable to create an exited lock owner");
	return child.pid;
}
test("dead conventional lock is reclaimed and convergence remains functional", async () => {
	const w = world(); remote(w, "f1", "remote\n"); put(w.a, ".git/git_converge.lock", String(exitedPid()));
	const r = await apply(w); expect(r.applied).toBe(true); expect(read(w.a, "f1")).toBe("remote\n"); expect(existsSync(join(w.a, ".git/git_converge.lock"))).toBe(false);
});
// The converge lock leaves JSON {pid,start_time} at the same path after every run (PIDIDENT1 ompkit-a0vy1).
test("a finished converge lock is reclaimed: its recorded incarnation is gone", async () => {
	const w = world(); remote(w, "f1", "remote\n");
	put(w.a, ".git/git_converge.lock", JSON.stringify({ pid: exitedPid(), start_time: "Sat Oct 31 13:22:18 2026" }));
	const r = await apply(w); expect(r.applied).toBe(true); expect(read(w.a, "f1")).toBe("remote\n"); expect(existsSync(join(w.a, ".git/git_converge.lock"))).toBe(false);
});
test("a live converge incarnation holds the lock; the same pid with another start does not", async () => {
	const live = incarnationSync(process.pid); if (!live) throw new Error("ps does not list this process");
	const held = world(), lock = join(held.a, ".git/git_converge.lock"), meta = JSON.stringify({ pid: process.pid, start_time: live.start });
	put(held.a, ".git/git_converge.lock", meta);
	expect((await apply(held)).reason).toBe("CONVERGE_BUSY"); expect(readFileSync(lock, "utf8")).toBe(meta);
	const reused = world(); remote(reused, "f1", "remote\n");
	put(reused.a, ".git/git_converge.lock", JSON.stringify({ pid: process.pid, start_time: "Thu Jan 1 00:00:00 1970" }));
	expect((await apply(reused)).applied).toBe(true); expect(read(reused.a, "f1")).toBe("remote\n");
});
test("malformed JSON lock metadata refuses instead of deleting it", async () => {
	const w = world(); put(w.a, ".git/git_converge.lock", '{"pid":"x"}');
	expect((await apply(w)).reason).toBe("CONVERGE_LOCK_UNVERIFIED"); expect(readFileSync(join(w.a, ".git/git_converge.lock"), "utf8")).toBe('{"pid":"x"}');
});
test("dead CAS authority is replaced using its exact token, not its pathname", async () => {
	const w = world(), pid = exitedPid();
	const token = spawnSync(realGit, ["-C", w.a, "hash-object", "-w", "--stdin"], { env: cleanEnv, input: `${pid}\nabandoned-unique-token\n`, encoding: "utf8" });
	if (token.status !== 0) throw new Error(token.stderr);
	git(w.a, "update-ref", "refs/omp-kit/converge-lock", token.stdout.trim()); put(w.a, ".git/git_converge.lock", String(pid)); remote(w, "f1", "remote\n");
	expect((await apply(w)).applied).toBe(true); expect(read(w.a, "f1")).toBe("remote\n"); expect(git(w.a, "for-each-ref", "--format=%(refname)", "refs/omp-kit/converge-lock")).toBe("");
});
async function convergeBootProbe(mode: "transient" | "timeout" | "foreign" | "slow") {
	// Switch only the module under test for parent replay; Git and its lock state are real.
	const source = await import(process.env.CONVERGE_BOOT_MODULE ?? "../../src/converge.ts");
	const w = world(), pid = exitedPid();
	const dir = git(w.a, "rev-parse", "--path-format=absolute", "--git-common-dir");
	const identity = statSync(dir, { bigint: true });
	const boot = "11111111-2222-4333-8444-555555555555";
	const scope = { dir, boot, dev: String(identity.dev), ino: String(identity.ino),
		start: "Sat Jan 1 00:00:00 2000", nonce: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee" };
	const marker = join(w.dir, "owner-boot-token"), ref = "refs/omp-kit/converge-lock";
	writeFileSync(marker, `${pid}\nscope-v1:${JSON.stringify(scope)}\n`);
	const token = git(w.a, "hash-object", "-w", "--no-filters", "--", marker);
	git(w.a, "update-ref", ref, token);
	put(w.a, ".git/git_converge.lock", String(pid));
	if (mode === "transient" || mode === "slow") remote(w, "f1", "remote after boot retry\n");

	let probes = 0;
	const run = processRunner.run;
	const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
	const seam = spyOn(processRunner, "run").mockImplementation(async (argv, options) => {
		if (argv[0] !== "/usr/sbin/sysctl" || argv[1] !== "-n" || argv[2] !== "kern.bootsessionuuid") return run(argv, options);
		// CONVERGEBOOT2: "slow" is a loaded host whose sysctl answers after 2 s: only a bound under 2 s times it out.
		const timedOut = (++probes === 1 && mode === "transient") || mode === "timeout" || (mode === "slow" && (options?.deadline_s ?? 0) < 2);
		const stdout = new TextEncoder().encode(timedOut ? "" : mode === "foreign" ? "21111111-2222-4333-8444-555555555555" : boot);
		return { rc: timedOut ? null : 0, timed_out: timedOut, killed: timedOut, truncated: false, total_truncated: false,
			stdout, stderr: new Uint8Array(), elapsed_s: timedOut ? (probes === 1 ? 1.1 : 1.2) : 0.01, captured_bytes: stdout.length,
			streamed_bytes: 0, stream_dropped_bytes: 0, sink_error: null };
	});
	try {
		Object.defineProperty(process, "platform", { ...platform, value: "darwin" });
		const result = await source.convergeRepository({ repo: w.a, apply: true });
		if (mode === "transient" || mode === "slow") {
			expect({ reason: result.reason, applied: result.applied, probes }).toEqual({ reason: null, applied: true, probes: mode === "slow" ? 1 : 2 });
			expect(read(w.a, "f1")).toBe("remote after boot retry\n");
			expect(git(w.a, "for-each-ref", "--format=%(refname)", ref)).toBe("");
			expect(read(w.a, ".git/git_converge.lock")).toBeNull();
		} else {
			expect({ reason: result.reason, applied: result.applied, probes }).toEqual(mode === "timeout"
				? { reason: "TOOL_TIMEOUT", applied: false, probes: 2 }
				: { reason: "CONVERGE_LOCK_UNVERIFIED", applied: false, probes: 1 });
			expect(git(w.a, "rev-parse", ref)).toBe(token);
			expect(read(w.a, ".git/git_converge.lock")).toBe(String(pid));
			if (mode === "timeout") {
				expect(result.conflicts).toEqual([expect.objectContaining({ kind: "TOOL_TIMEOUT", detail: expect.stringContaining("1.1s, 1.2s") })]);
			}
		}
	} finally {
		seam.mockRestore();
		Object.defineProperty(process, "platform", platform);
	}
}

test("CONVERGEBOOT1 retries a timed boot query before judging the same owner", () => convergeBootProbe("transient"), fixtureDeadlineS(20) * 1000);
test("CONVERGEBOOT1 persistent timeout is named without changing custody", () => convergeBootProbe("timeout"), fixtureDeadlineS(20) * 1000);
test("CONVERGEBOOT1 an actual foreign boot remains unverified", () => convergeBootProbe("foreign"), fixtureDeadlineS(20) * 1000);
test("CONVERGEBOOT2 a 2 s boot query under load still matches the same-boot owner", () => convergeBootProbe("slow"), fixtureDeadlineS(20) * 1000);

test("SAVEFAST3: only a proved copy bypasses the live canonical lease", async () => {
	const canonical = world(), privateRepo = world(), ref = "refs/omp-kit/converge-lock";
	const entered = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>();
	const canonicalRun = convergeRepository({ repo: canonical.a, push: true, beforePush: async () => {
		entered.resolve();
		await finish.promise;
		return { allow: false, reason: "fixture finished" };
	} });
	try {
		await Promise.race([entered.promise, canonicalRun.then(result => { throw new Error(`Lock fixture did not enter beforePush: ${JSON.stringify(result)}`); })]);
		const original = git(canonical.a, "rev-parse", ref);
		const canonicalFile = join(canonical.a, ".git/git_converge.lock");
		const privateFile = join(privateRepo.a, ".git/git_converge.lock");
		const alias = join(canonical.dir, "same-git-dir");
		symlinkSync(canonical.a, alias);
		expect((await convergeRepository({ repo: alias, apply: true })).reason).toBe("CONVERGE_BUSY");
		expect(readFileSync(canonicalFile, "utf8")).toBe(String(process.pid));

		// Real Git moves the exact object/ref; like native ovnfs this does not
		// copy the conventional PID file, which is outside the ref store.
		git(privateRepo.a, "fetch", "-q", "--no-tags", canonical.a, `${ref}:${ref}`);
		expect(git(privateRepo.a, "rev-parse", ref)).toBe(original);
		expect(existsSync(privateFile)).toBe(false);
		remote(privateRepo, "f1", "private upstream\n");
		const result = await apply(privateRepo);
		expect(result.applied, result.reason ?? "").toBe(true);
		expect(read(privateRepo.a, "f1")).toBe("private upstream\n");
		expect(git(privateRepo.a, "for-each-ref", "--format=%(refname)", ref)).toBe("");

		const putToken = (body: string) => {
			const input = join(privateRepo.dir, "lock-token");
			writeFileSync(input, body);
			const sha = git(privateRepo.a, "hash-object", "-w", "--no-filters", "--", input);
			git(privateRepo.a, "update-ref", ref, sha);
			return sha;
		};
		const raw = git(canonical.a, "cat-file", "blob", original);
		const [pid, stamp] = raw.split("\n");
		const scope = JSON.parse(stamp.slice("scope-v1:".length));
		const legacy = putToken(`${pid}\nlegacy-live-token\n`);
		expect((await apply(privateRepo)).reason).toBe("CONVERGE_BUSY");
		expect(git(privateRepo.a, "rev-parse", ref)).toBe(legacy);
		for (const patch of [
			{ dir: privateRepo.a }, { boot: scope.boot.replace(/^./, (first: string) => first === "a" ? "b" : "a") },
		]) {
			const unknown = putToken(`${pid}\nscope-v1:${JSON.stringify({ ...scope, ...patch })}\n`);
			expect((await apply(privateRepo)).reason).toBe("CONVERGE_LOCK_UNVERIFIED");
			expect(git(privateRepo.a, "rev-parse", ref)).toBe(unknown);
		}
		// Mint a real same-instance lease, then inject that precise live token
		// immediately after the next claimant's CAS, before any PID-file open.
		git(privateRepo.a, "update-ref", "-d", ref, git(privateRepo.a, "rev-parse", ref));
		let localLease: string | undefined;
		await apply(privateRepo, { push: true, beforePush: () => {
			localLease = git(privateRepo.a, "rev-parse", ref);
			return { allow: false, reason: "fixture leased" };
		} });
		if (!localLease) throw new Error("Fixture did not mint a local scoped lease");
		git(privateRepo.a, "update-ref", ref, original);
		const racedResult = raced(privateRepo, "after_lock_ref", `g(a, "update-ref", ${JSON.stringify(ref)}, ${JSON.stringify(localLease)}, args[4]);`);
		expect(racedResult.reason).toBe("CONVERGE_BUSY");
		expect(git(privateRepo.a, "rev-parse", ref)).toBe(localLease);
		expect(existsSync(privateFile)).toBe(false);
		git(privateRepo.a, "update-ref", ref, original);
		for (const [contents, reason] of [
			[String(process.pid), "CONVERGE_BUSY"],
			["", "CONVERGE_LOCK_UNVERIFIED"],
			[String(exitedPid()), "CONVERGE_LOCK_UNVERIFIED"],
		]) {
			writeFileSync(privateFile, contents);
			expect((await apply(privateRepo)).reason).toBe(reason);
			expect(readFileSync(privateFile, "utf8")).toBe(contents);
			expect(git(privateRepo.a, "rev-parse", ref)).toBe(original);
		}
		expect(git(canonical.a, "rev-parse", ref)).toBe(original);
		expect(readFileSync(canonicalFile, "utf8")).toBe(String(process.pid));
	} finally {
		finish.resolve();
		await canonicalRun;
	}
	expect(git(canonical.a, "for-each-ref", "--format=%(refname)", ref)).toBe("");
}, fixtureDeadlineS(20) * 1000);
// Fixture setup, runtime startup and rendezvous are not latency assertions.
// Scale their bounds together; production lock checks and the file budget stay unchanged.
test("two simultaneous stale-lock reclaimers cannot delete the active replacement lock", async () => {
	const w = world(); remote(w, "f1", "remote\n"); put(w.a, ".git/git_converge.lock", String(exitedPid()));
	const bin = join(w.dir, "concurrent-bin"); mkdirSync(bin);
	const wrapper = join(bin, "git");
	writeFileSync(wrapper, `#!${process.execPath}
import {spawnSync} from 'node:child_process'; import {existsSync,readFileSync,writeFileSync} from 'node:fs'; import {join} from 'node:path';
const args=process.argv.slice(2), label=process.env.CONVERGE_CASE, other=label==='a'?'b':'a', dir=${JSON.stringify(w.dir)}, real=${JSON.stringify(realGit)};
function waitFor(path){const deadline=Date.now()+${fixtureDeadlineS(10) * 1000};while(!existsSync(path)){if(Date.now()>deadline)throw new Error('concurrency rendezvous timed out: '+path);Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,5);}}
if(args[2]==='update-ref'&&args[3]==='refs/omp-kit/converge-lock'){writeFileSync(join(dir,'ready-'+label),'ready');waitFor(join(dir,'ready-'+other));}
if(args[2]==='symbolic-ref'){waitFor(join(dir,'finished-'+other));if(readFileSync(join(${JSON.stringify(w.a)},'.git/git_converge.lock'),'utf8')!==String(process.ppid))throw new Error('active replacement PID file was removed');}
const p=spawnSync(real,args,{env:process.env,input:readFileSync(0)});process.stdout.write(p.stdout??'');process.stderr.write(p.stderr??'');process.exit(p.status??1);
`);
	chmodSync(wrapper, 0o755);
	const source = `import {convergeRepository} from ${JSON.stringify(join(root, "src/converge.ts"))};import {writeFileSync} from 'node:fs';const r=await convergeRepository({repo:${JSON.stringify(w.a)},apply:true});writeFileSync(${JSON.stringify(join(w.dir, "finished-"))}+process.env.CONVERGE_CASE,'finished');console.log(JSON.stringify(r));`;
	const children = ["a", "b"].map(label => Bun.spawn([process.execPath, "-e", source], { env: { ...cleanEnv, PATH: `${bin}:${cleanEnv.PATH}`, CONVERGE_CASE: label }, stdout: "pipe", stderr: "pipe" }));
	const outputs = await Promise.all(children.map(async child => { const [stdout, stderr, status] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]); if (status !== 0) throw new Error(stderr); return JSON.parse(stdout) as ConvergeResult; }));
	expect(outputs.filter(r => r.applied)).toHaveLength(1); expect(outputs.filter(r => r.reason === "CONVERGE_BUSY")).toHaveLength(1); expect(read(w.a, "f1")).toBe("remote\n"); expect(existsSync(join(w.a, ".git/git_converge.lock"))).toBe(false); expect(git(w.a, "for-each-ref", "--format=%(refname)", "refs/omp-kit/converge-lock")).toBe("");
}, fixtureDeadlineS(20) * 1000);
test("unverifiable stale-file ownership refuses instead of deleting an unknown lock", async () => {
	const w = world(); put(w.a, ".git/git_converge.lock", "not-a-verifiable-owner");
	expect((await apply(w)).reason).toBe("CONVERGE_LOCK_UNVERIFIED"); expect(readFileSync(join(w.a, ".git/git_converge.lock"), "utf8")).toBe("not-a-verifiable-owner"); expect(git(w.a, "for-each-ref", "--format=%(refname)", "refs/omp-kit/converge-lock")).toBe("");
});
test("a dead CAS owner permits recovery of its interrupted empty PID-file write", async () => {
	const w = world(), pid = exitedPid(), token = spawnSync(realGit, ["-C", w.a, "hash-object", "-w", "--stdin"], { env: cleanEnv, input: `${pid}\ncrashed-before-pid-write\n`, encoding: "utf8" });
	if (token.status !== 0) throw new Error(token.stderr);
	git(w.a, "update-ref", "refs/omp-kit/converge-lock", token.stdout.trim()); put(w.a, ".git/git_converge.lock", "");
	expect((await apply(w)).applied).toBe(true); expect(existsSync(join(w.a, ".git/git_converge.lock"))).toBe(false); expect(git(w.a, "for-each-ref", "--format=%(refname)", "refs/omp-kit/converge-lock")).toBe("");
});
// REFLOCK1: <common-git-dir>/refs/omp-kit/converge-lock.lock is a distinct ephemeral
// artifact with an unknown owner. It is never judged stale from age or blank content and
// never unlinked; a Git ref lock is a typed refusal, not the kit CAS busy state.
test("a per-ref Git lock refuses without inference about its owner and preserves local work", async () => {
	const w = world(); local(w.a, "f1", "kept local work\n"); put(w.a, "f2", "dirty local work\n");
	const held = join(w.a, ".git/refs/omp-kit/converge-lock.lock");
	mkdirSync(join(w.a, ".git/refs/omp-kit"), { recursive: true });
	writeFileSync(held, "held by a competing Git writer\n");
	const before = state(w.a);
	const r = await apply(w);
	// Planted original false outcome: before REFLOCK1 this returned CONVERGE_BUSY
	// after twenty silent retries and told the caller to wait for a kit publisher.
	expect(r.reason).toBe("CONVERGE_REF_LOCKED");
	expect(r.conflicts).toHaveLength(1);
	expect(r.conflicts[0]?.detail).toContain(held);
	expect(r.conflicts[0]?.detail).toContain("owner unverified");
	expect(readFileSync(held, "utf8")).toBe("held by a competing Git writer\n");
	expect(existsSync(join(w.a, ".git/git_converge.lock"))).toBe(false);
	expect(git(w.a, "for-each-ref", "--format=%(refname)", "refs/omp-kit/converge-lock")).toBe("");
	expect(state(w.a)).toEqual(before);
	expect(read(w.a, "f1")).toBe("kept local work\n");
	expect(read(w.a, "f2")).toBe("dirty local work\n");
});
test("a symlinked per-ref lock is not followed and fails closed without touching its target", async () => {
	const w = world(); local(w.a, "f1", "local\n");
	const store = join(w.a, ".git/refs/omp-kit");
	mkdirSync(store, { recursive: true });
	const target = join(w.dir, "poison-target");
	writeFileSync(target, "outside bytes\n");
	symlinkSync(target, join(store, "converge-lock.lock"));
	const before = state(w.a);
	const r = await apply(w);
	expect(r.reason).toBe("CONVERGE_LOCK_UNVERIFIED");
	expect(r.conflicts[0]?.detail).toContain("Hostile ref lock");
	expect(readFileSync(target, "utf8")).toBe("outside bytes\n");
	expect(readlinkSync(join(store, "converge-lock.lock"))).toBe(target);
	expect(existsSync(join(w.a, ".git/git_converge.lock"))).toBe(false);
	expect(git(w.a, "for-each-ref", "--format=%(refname)", "refs/omp-kit/converge-lock")).toBe("");
	expect(state(w.a)).toEqual(before);
});
test("CONVERGELOCK2-release: packed-refs contention preserves stale authority and the overlap refusal", async () => {
	const w = world(), ref = "refs/omp-kit/converge-lock", input = join(w.dir, "lock-token");
	remote(w, "f1", "upstream change\n");
	git(w.a, "fetch", "-q", "origin");
	put(w.a, "f1", "peer edit\n");
	const before = state(w.a);
	writeFileSync(input, `${exitedPid()}\nabandoned-unique-token\n`);
	const previous = git(w.a, "hash-object", "-w", "--no-filters", "--", input);
	git(w.a, "update-ref", ref, previous);

	const packedLock = join(w.a, ".git/packed-refs.lock");
	const request = { command, flags: new Map<string, string | true>([["--repo", w.a], ["--apply", true], ["--no-fetch", true]]), json: true, robot: false };
	// The files backend must lock packed-refs even to delete an exclusively loose ref.
	writeFileSync(packedLock, "", { flag: "wx" });
	utimesSync(packedLock, 946684800, 946684800); // explicitly older than custody; equal/newer is held
	try {
		const blocked = await convergeCommand(request);
		expect(blocked.code, blocked.errors?.[0]?.message).toBe(1);
		// CONVERGELOCK1_B2 (.98): an empty holderless packed-refs.lock older than custody is named stale, still untouched.
		expect(blocked.data).toMatchObject({ state: "REFUSED", reason: "CONVERGE_STALE_REF_LOCK", applied: false });
		expect(blocked.data).toHaveProperty("conflicts.0.detail", expect.stringContaining(packedLock));
		expect(git(w.a, "rev-parse", ref)).toBe(previous);
		expect(existsSync(join(w.a, ".git/git_converge.lock"))).toBe(false);
		expect(readFileSync(packedLock, "utf8")).toBe("");
		expect(state(w.a)).toEqual(before);
	} finally {
		unlinkSync(packedLock); // The fixture is this Git lock's owner.
	}
	const recovered = await convergeCommand(request);
	expect(recovered.code).toBe(1);
	expect(recovered.data).toMatchObject({ state: "REFUSED", reason: "OVERLAP", applied: false });
	expect(git(w.a, "for-each-ref", "--format=%(refname)", ref)).toBe("");
	expect(existsSync(join(w.a, ".git/git_converge.lock"))).toBe(false);
	expect(state(w.a)).toEqual(before);
}, fixtureDeadlineS(20) * 1000);
test("CONVERGELOCK2-release: a replacement token is not removed and loss is explicit", () => {
	const w = world(), ref = "refs/omp-kit/converge-lock";
	remote(w, "f1", "upstream change\n");
	const input = join(w.dir, "replacement-token");
	writeFileSync(input, `${process.pid}\nreplacement-unique-token\n`);
	const replacement = git(w.a, "hash-object", "-w", "--no-filters", "--", input);
	const result = raced(w, "before_ref", `g(a, "update-ref", ${JSON.stringify(ref)}, ${JSON.stringify(replacement)});`);
	expect(result).toMatchObject({ state: "REFUSED", reason: "CONVERGE_LOCK_LOST", applied: true, pushed: false });
	expect(git(w.a, "rev-parse", ref)).toBe(replacement);
	expect(existsSync(join(w.a, ".git/git_converge.lock"))).toBe(true);
}, fixtureDeadlineS(30) * 1000);
test("report mode acquires no CAS authority or PID file and changes no refs or index", async () => {
	const w = world(); remote(w, "f1", "remote\n"); git(w.a, "fetch", "-q", "origin");
	const refs = git(w.a, "for-each-ref", "--format=%(refname) %(objectname)"), index = readFileSync(join(w.a, ".git/index"));
	const r = await convergeRepository({ repo: w.a, fetch: false });
	expect(r.state).toBe("FAST_FORWARD"); expect(r.applied).toBe(false); expect(git(w.a, "for-each-ref", "--format=%(refname) %(objectname)")).toBe(refs); expect(readFileSync(join(w.a, ".git/index"))).toEqual(index); expect(existsSync(join(w.a, ".git/git_converge.lock"))).toBe(false); expect(read(w.a, "f1")).toBe("f1 v0\n");
});

// CONVERGELOCK1 frozen TEST-ONLY capsule: only tests, no product code.
const convergeLockRef = "refs/omp-kit/converge-lock";
async function releaseSpecimen(options: ConvergeOptions) {
	const modulePath = process.env.CONVERGE_MODULE ?? "../../src/converge.ts";
	const { convergeRepository: execute } = await import(modulePath);
	try {
		const result: ConvergeResult = await execute(options);
		return { reason: result.reason, diagnostic: result.conflicts.map(item => item.detail ?? "").join("\n") };
	} catch (error) {
		return { reason: null, diagnostic: error instanceof Error ? error.message : String(error) };
	}
}
async function latePackedRelease(mode: "storage" | "lost") {
	const w = world(), packed = join(w.a, ".git/packed-refs.lock");
	local(w.a, "f1", "candidate kept private\n");
	const baselineRemote = git(w.bare, "rev-parse", "refs/heads/main");
	let acquired = "", replacement = "";
	const result = await releaseSpecimen({
		repo: w.a, push: true,
		beforePush: () => {
			acquired = git(w.a, "rev-parse", convergeLockRef);
			if (mode === "storage") writeFileSync(packed, "");
			else {
				const payload = join(w.dir, "other-owner-token");
				writeFileSync(payload, "other contender fixture\n");
				replacement = git(w.a, "hash-object", "-w", "--", payload);
				git(w.a, "update-ref", convergeLockRef, replacement, acquired);
			}
			return { allow: false, reason: "FIXTURE_NO_PUSH" };
		},
	});
	expect(acquired).not.toBe("");
	expect(git(w.bare, "rev-parse", "refs/heads/main")).toBe(baselineRemote);
	if (mode === "storage") {
		const failed = runFixture(["git", "-C", w.a, "update-ref", "-d", convergeLockRef, acquired], {
			label: "same exact CAS delete with fixture packed lock",
		});
		const stderr = new TextDecoder().decode(failed.stderr);
		expect(failed.rc).toBe(1);
		expect(stderr).toMatch(/packed-refs\.lock.*File exists/);
		expect(git(w.a, "rev-parse", convergeLockRef)).toBe(acquired);
		expect(existsSync(packed)).toBe(true);
		expect(result.diagnostic, `not ok CONVERGELOCK1_B1: real Git stderr was masked: ${JSON.stringify(result)}`).toContain(stderr);
		expect(result.reason).toBe("CONVERGE_REF_RELEASE_FAILED");
		expect(result.diagnostic).not.toContain("authority changed");
	} else {
		expect(git(w.a, "rev-parse", convergeLockRef)).toBe(replacement);
		expect(replacement).not.toBe(acquired);
		expect(result.reason).toBe("CONVERGE_LOCK_LOST");
		expect(result.diagnostic).not.toContain("packed-refs.lock");
	}
}
test("CONVERGELOCK1_B1 release preserves verbatim Git store failure", () => latePackedRelease("storage"), fixtureDeadlineS(25) * 1000);
test("CONVERGELOCK1_B1 release keeps a proved changed authority OID as CONVERGE_LOCK_LOST", () => latePackedRelease("lost"), fixtureDeadlineS(25) * 1000);

async function preflightRefStore(mode: "stale" | "active") {
	const w = world(), packed = join(w.a, ".git/packed-refs.lock"), pinPrefix = "refs/omp-kit/land-candidates/";
	local(w.a, "f1", "must not publish\n");
	const before = state(w.a), index = readFileSync(join(w.a, ".git/index")), remoteBefore = git(w.bare, "rev-parse", "refs/heads/main");
	const tokenPath = join(w.dir, "dead-token");
	writeFileSync(tokenPath, `${exitedPid()}\nfixture-dead-owner-token\n`);
	const token = git(w.a, "hash-object", "-w", "--", tokenPath);
	git(w.a, "update-ref", convergeLockRef, token);
	writeFileSync(packed, mode === "stale" ? "" : "held by another writer\n");
	utimesSync(packed, 946684800, 946684800);
	let reachedPush = false;
	const result = await releaseSpecimen({
		repo: w.a, push: true, beforePush: () => { reachedPush = true; return { allow: false, reason: "FIXTURE_NO_PUSH" }; },
	});
	if (mode === "stale") {
		expect(result.reason, `not ok CONVERGELOCK1_B2: expected early stale Git ref-lock classification, received ${JSON.stringify(result)}`)
			.toBe("CONVERGE_STALE_REF_LOCK");
		expect(result.diagnostic).toContain(packed);
	} else {
		expect(["CONVERGE_REF_LOCKED", "CONVERGE_LOCK_UNVERIFIED"]).toContain(result.reason);
		expect(result.reason).not.toBe("CONVERGE_STALE_REF_LOCK");
	}
	expect(reachedPush).toBe(false);
	expect(git(w.a, "rev-parse", convergeLockRef)).toBe(token);
	expect(git(w.a, "for-each-ref", "--format=%(refname)", pinPrefix)).toBe("");
	expect(git(w.bare, "rev-parse", "refs/heads/main")).toBe(remoteBefore);
	expect(state(w.a)).toEqual(before);
	expect(readFileSync(join(w.a, ".git/index"))).toEqual(index);
	expect(readFileSync(packed, "utf8")).toBe(mode === "stale" ? "" : "held by another writer\n");
}
test("CONVERGELOCK1_B2 preflight refuses a proven stale store lock before any write", () => preflightRefStore("stale"), fixtureDeadlineS(25) * 1000);
test("CONVERGELOCK1_B2 preflight holds an active store lock without claiming stale", () => preflightRefStore("active"), fixtureDeadlineS(25) * 1000);

async function lockCrossDevice(mode: "copied" | "foreign" | "forged" | "unbound" | "live") {
	const source = await import(process.env.CONVERGE_MODULE ?? "../../src/converge.ts");
	const canonical = world(), privateRepo = world();
	const sourceDir = git(canonical.a, "rev-parse", "--path-format=absolute", "--git-common-dir");
	const targetDir = git(privateRepo.a, "rev-parse", "--path-format=absolute", "--git-common-dir");
	const found = runFixture(process.platform === "darwin" ? ["/usr/sbin/sysctl", "-n", "kern.bootsessionuuid"] : ["cat", "/proc/sys/kernel/random/boot_id"], { floor_s: 5, label: "fixture native boot identity" });
	expect(found.rc).toBe(0);
	const boot = new TextDecoder().decode(found.stdout).trim().toLowerCase();
	const parent = fs.statSync(sourceDir, { bigint: true });
	const active = mode === "live" ? incarnationSync(process.pid) : null;
	if (mode === "live") expect(active).not.toBeNull();
	const pid = active?.pid ?? exitedPid();
	const owner = { dir: sourceDir, boot: mode === "foreign" ? "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" : boot,
		dev: String(parent.dev), ino: String(mode === "forged" ? parent.ino + 1n : parent.ino),
		start: active?.start ?? "Sat Jan 1 00:00:00 2000", nonce: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" };
	const marker = join(canonical.dir, "scope-token");
	writeFileSync(marker, `${pid}\nscope-v1:${JSON.stringify(owner)}\n`);
	const token = git(canonical.a, "hash-object", "-w", "--no-filters", "--", marker);
	git(canonical.a, "update-ref", convergeLockRef, token);
	git(privateRepo.a, "fetch", "-q", "--no-tags", canonical.a, `${convergeLockRef}:${convergeLockRef}`);
	expect(git(privateRepo.a, "rev-parse", convergeLockRef)).toBe(token);
	remote(privateRepo, "f1", "private fixture upstream\n");
	const stat = fs.statSync;
	const wrapped = (path: Parameters<typeof stat>[0], options?: Parameters<typeof stat>[1]) => {
		const observed = Reflect.apply(stat, fs, [path, options]);
		return path === targetDir && typeof observed.dev === "bigint" ? Object.assign(observed, { dev: parent.dev + 1n }) : observed;
	};
	const device = spyOn(fs, "statSync").mockImplementation(wrapped as typeof stat);
	try {
		const verifiedCopy = { sourceRepo: canonical.a, sourceCommonDir: sourceDir, checkout: privateRepo.a, checkoutCommonDir: targetDir, copiedLockOid: token };
		const result: ConvergeResult = await Reflect.apply(source.convergeRepository, undefined, [{
			repo: privateRepo.a, apply: true, ...(mode === "unbound" ? {} : { verifiedCopy }),
		}]);
		if (mode === "copied") {
			expect({ applied: result.applied, reason: result.reason }, `not ok CONVERGELOCK1_A: ${JSON.stringify(result)}`).toEqual({ applied: true, reason: null });
			expect(read(privateRepo.a, "f1")).toBe("private fixture upstream\n");
			expect(git(privateRepo.a, "for-each-ref", "--format=%(objectname)", convergeLockRef)).toBe("");
		} else {
			expect(result.applied, JSON.stringify(result)).toBe(false);
			expect(result.reason, `not ok CONVERGELOCK1_A negative ${mode}: ${JSON.stringify(result)}`).toBe(mode === "live" ? "CONVERGE_BUSY" : "CONVERGE_LOCK_UNVERIFIED");
			expect(git(privateRepo.a, "rev-parse", convergeLockRef)).toBe(token);
		}
		expect(git(canonical.a, "rev-parse", convergeLockRef)).toBe(token);
	} finally { device.mockRestore(); }
}
test("CONVERGELOCK1_A reclaims a verified dead copied converge lock on another device", () => lockCrossDevice("copied"), fixtureDeadlineS(25) * 1000);
test.each(["foreign", "forged", "unbound", "live"] as const)("CONVERGELOCK1_A holds unqualified copied scope: %s", (mode) => lockCrossDevice(mode), fixtureDeadlineS(25) * 1000);

type CommandResult = { code: number; data: { overall?: string; state?: string; reason?: string | null; applied?: boolean; conflicts?: readonly { path: string; kind: string }[]; [key: string]: unknown }; errors?: readonly { code: string; message: string; remediation: string }[]; verification?: string };
async function commandSpecimen() {
	const modulePath = process.env.CONVERGE_MODULE ?? "../../src/converge.ts";
	return (await import(modulePath)).convergeCommand as (request: { command: typeof command; flags: ReadonlyMap<string, string | true>; json: boolean; robot: boolean }) => Promise<CommandResult>;
}
test("CONVERGELOCK1_C report: report mode keeps code 0, empty errors and unchanged refs", async () => {
	const w = world(); remote(w, "f1", "remote\n"); git(w.a, "fetch", "-q", "origin");
	const refs = git(w.a, "for-each-ref", "--format=%(refname) %(objectname)"), index = readFileSync(join(w.a, ".git/index"));
	const result = await (await commandSpecimen())({ command, flags: new Map<string, string | true>([["--repo", w.a], ["--no-fetch", true]]), json: true, robot: false });
	expect(result.code, `not ok CONVERGELOCK1_C report: ${JSON.stringify(result)}`).toBe(0);
	expect(result.errors ?? []).toEqual([]); expect(result.data).toMatchObject({ state: "FAST_FORWARD", applied: false }); expect(result.data).not.toHaveProperty("overall");
	expect(git(w.a, "for-each-ref", "--format=%(refname) %(objectname)")).toBe(refs); expect(readFileSync(join(w.a, ".git/index"))).toEqual(index); expect(read(w.a, "f1")).toBe("f1 v0\n");
});
test("CONVERGELOCK1_C refuses: a dirty-overlap refusal maps to the typed envelope", async () => {
	const w = world(); remote(w, "f1", "remote\n"); put(w.a, "f1", "peer\n"); const before = state(w.a);
	const execute = await commandSpecimen();
	const result = await execute({ command, flags: new Map<string, string | true>([["--repo", w.a], ["--apply", true]]), json: true, robot: false });
	expect(result, `not ok CONVERGELOCK1_C refuses: expected typed REFUSED envelope, received ${JSON.stringify(result)}`).toMatchObject({ code: 1, verification: "PERFORMED", data: { overall: "REFUSED", state: "REFUSED", reason: "OVERLAP", applied: false } });
	expect(result.data.conflicts).toContainEqual({ path: "f1", kind: "DIRTY_OVERLAP" });
	expect(result.errors).toHaveLength(1); const failure = result.errors?.[0];
	expect(failure?.code).toBe("OVERLAP"); expect(failure?.message).toContain("OVERLAP"); expect(failure?.message).toContain("f1"); expect(failure?.remediation).toContain("read-only");
	expect(state(w.a)).toEqual(before);
	// A thrown Git/I/O failure stays UNVERIFIED code 3 and is never translated into a refusal envelope.
	const failed = await execute({ command, flags: new Map<string, string | true>([["--repo", join(w.dir, "missing-repo")], ["--no-fetch", true]]), json: true, robot: false });
	expect(failed).toMatchObject({ code: 3, verification: "UNVERIFIED", data: { overall: "UNVERIFIED" } }); expect(failed.errors?.[0]?.code).toBe("CONVERGE_FAILED");
});
