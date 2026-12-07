import { afterAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type * as RepairModule from "../../src/repair.ts";
import { undoMutation } from "../../src/mutations.ts";
import { cleanupAllOwnedTmp, ownedTmp, ownedTmpRoot } from "../../src/kitlib/tmp.ts";
// The planted box points REPAIR_MODULE at the parent commit's src/repair.ts; the default is the module under test.
const { planRepair, applyRepairPlan } = (await import(process.env.REPAIR_MODULE ?? "../../src/repair.ts")) as typeof RepairModule;
afterAll(cleanupAllOwnedTmp);

const KIT = "kit-owned planning protocol\n";
const EDITED = "my own edits to the planning skill\nsecond line\n";
const sha = (text: string) => createHash("sha256").update(text).digest("hex");

type Fixture = { workspace: string; root: string; home: string; stateRoot: string; skill: string; sibling: string };
/** The mutation engine pins directories by birth time; a checkout on a filesystem that reports none (ovnfs) falls back to the real temp directory. */
function scratchRoot(): string {
	const repoLocal = join(import.meta.dir, "../../var/agent-tmp");
	return lstatSync(repoLocal, { bigint: true }).birthtimeNs === 0n ? realpathSync(ownedTmpRoot()) : repoLocal;
}
function fixture(local: "edited" | "same" | "absent"): Fixture {
	const workspace = ownedTmp("repair-skills", { root: scratchRoot() }).path;
	const root = join(workspace, "release"), home = join(workspace, "home"), stateRoot = join(workspace, "state");
	mkdirSync(join(root, "rules"), { recursive: true });
	mkdirSync(join(root, "skills", "jeff-planning-enhanced"), { recursive: true });
	mkdirSync(home);
	const rule = "Kit rule\n";
	writeFileSync(join(root, "rules", "managed.md"), rule);
	writeFileSync(join(root, "MANIFEST.tsv"), `name\tsha256\tclass\tpack\nmanaged\t${sha(rule)}\talways\taaaaaaa\n`);
	writeFileSync(join(root, "skills", "jeff-planning-enhanced", "SKILL.md"), KIT);
	const skillDir = join(home, ".agents", "skills", "jeff-planning-enhanced");
	const sibling = join(home, ".agents", "skills", "other-skill", "SKILL.md");
	mkdirSync(join(home, ".agents", "skills", "other-skill"), { recursive: true });
	writeFileSync(sibling, "someone else's skill\n");
	const skill = join(skillDir, "SKILL.md");
	if (local !== "absent") {
		mkdirSync(skillDir, { recursive: true });
		writeFileSync(skill, local === "same" ? KIT : EDITED);
		chmodSync(skill, 0o640);
	}
	return { workspace, root, home, stateRoot, skill, sibling };
}
const input = (f: Fixture) => ({ root: f.root, home: f.home, stateRoot: f.stateRoot, scope: "skills" });
function listing(path: string): string[] {
	return existsSync(path) ? readdirSync(path, { recursive: true }).map(String).sort() : [];
}

test("plan states the backup root and the local sha256, and writes nothing", async () => {
	const f = fixture("edited");
	const decision = await planRepair(input(f));
	expect(decision.status).toBe("READY");
	if (decision.status !== "READY") return;
	expect(decision.scope).toBe("skills");
	expect(decision.changes).toBe(1);
	const [step] = decision.steps;
	expect(step!.action).toBe("update");
	expect(step!.path).toBe(".agents/skills/jeff-planning-enhanced/SKILL.md");
	expect(step!.command).toContain("would_backup=true");
	expect(step!.command).toContain(`backup_root=${join(f.stateRoot, "backups")}`);
	expect(step!.command).toContain(`before_sha256=${sha(EDITED)}`);
	expect(step!.beforeSha256).toBe(sha(EDITED));
	expect(step!.afterSha256).toBe(sha(KIT));
	expect(readFileSync(f.skill, "utf8")).toBe(EDITED);
	expect(existsSync(join(f.stateRoot, "backups"))).toBe(false);
});

test("apply saves the edited local file before overwriting it and undo restores it byte for byte", async () => {
	const f = fixture("edited");
	const decision = await planRepair(input(f));
	expect(decision.status).toBe("READY");
	const siblingBefore = readFileSync(f.sibling);
	const result = applyRepairPlan(decision, { confirmed: true });
	expect(result.status).toBe("APPLIED");
	expect(result.receiptId).toMatch(/^[0-9a-f-]{36}$/);
	expect(readFileSync(f.skill, "utf8")).toBe(KIT);
	expect(readFileSync(join(f.stateRoot, "backups", result.receiptId!, "0.bak"), "utf8")).toBe(EDITED);
	expect(readFileSync(f.sibling).equals(siblingBefore)).toBe(true);

	undoMutation(f.stateRoot, result.receiptId!, { confirmed: true });
	expect(readFileSync(f.skill, "utf8")).toBe(EDITED);
	expect(statSync(f.skill).mode & 0o7777).toBe(0o640);
	expect(readFileSync(f.sibling).equals(siblingBefore)).toBe(true);
});

test("a missing local copy is created (directory included) with nothing to back up, and undo removes it", async () => {
	const f = fixture("absent");
	const decision = await planRepair(input(f));
	expect(decision.status).toBe("READY");
	if (decision.status !== "READY") return;
	expect(decision.steps[0]!.action).toBe("install");
	expect(decision.steps[0]!.command).toContain("would_backup=false");
	const result = applyRepairPlan(decision, { confirmed: true });
	expect(readFileSync(f.skill, "utf8")).toBe(KIT);
	undoMutation(f.stateRoot, result.receiptId!, { confirmed: true });
	expect(existsSync(f.skill)).toBe(false);
});

test("a matching local copy plans nothing and applies nothing", async () => {
	const f = fixture("same");
	const decision = await planRepair(input(f));
	expect(decision.status).toBe("READY");
	if (decision.status !== "READY") return;
	expect(decision.changes).toBe(0);
	const result = applyRepairPlan(decision, { confirmed: true });
	expect(result.status).toBe("UNCHANGED");
	expect(result.receiptId).toBeNull();
	expect(listing(f.stateRoot)).toEqual([]);
	expect(readFileSync(f.skill, "utf8")).toBe(KIT);
});

test("a local SKILL.md that is a link is refused and neither it nor its target is touched", async () => {
	const f = fixture("absent");
	const target = join(f.workspace, "elsewhere.md");
	writeFileSync(target, EDITED);
	mkdirSync(join(f.home, ".agents", "skills", "jeff-planning-enhanced"), { recursive: true });
	symlinkSync(target, f.skill);
	const decision = await planRepair(input(f));
	expect(decision.status).toBe("REFUSED");
	expect(decision.status === "REFUSED" ? decision.refusal.code : "").toBe("SKILL_UNVERIFIED");
	expect(readFileSync(target, "utf8")).toBe(EDITED);
	expect(existsSync(join(f.stateRoot, "backups"))).toBe(false);
});

test("an edit made between plan and apply is not overwritten", async () => {
	const f = fixture("edited");
	const decision = await planRepair(input(f));
	expect(decision.status).toBe("READY");
	writeFileSync(f.skill, "edited again after the plan\n");
	expect(() => applyRepairPlan(decision, { confirmed: true })).toThrow("FRESH_PLAN");
	expect(readFileSync(f.skill, "utf8")).toBe("edited again after the plan\n");
});
