import { expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, readlinkSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";

const root = resolve(import.meta.dir, "../..");
const version = "0.13.1";
const binary = '#!/bin/sh\n: > "$OVNFS_CALLED"\nprintf "ovnfs v0.13.1\\n"\n';

function checkUpdate(mode: "plan" | "apply", layout: "managed" | "other-launcher" | "sibling-tree" | "escaped-target") {
	const work = ownedTmp("tool-update-tern", { root: join(root, "var", "agent-tmp") });
	try {
		const home = realpathSync(work.path);
		const versions = join(home, "Library", "Application Support", "Tern", "ovnfs", "versions");
		const bin = layout === "other-launcher" ? join(home, "bin", "ovnfs") : join(home, ".local", "bin", "ovnfs");
		const target = layout === "sibling-tree" ? join(`${versions}-other`, version)
			: layout === "escaped-target" ? join(home, version) : join(versions, version);
		mkdirSync(dirname(bin), { recursive: true });
		mkdirSync(dirname(target), { recursive: true });
		writeFileSync(target, binary, { mode: 0o755 });
		const linkTarget = layout === "escaped-target" ? join(versions, version) : target;
		if (layout === "escaped-target") {
			mkdirSync(versions, { recursive: true });
			symlinkSync(target, linkTarget);
		}
		symlinkSync(linkTarget, bin);
		const called = join(home, "ovnfs-called");
		const skill = join(home, "SKILL.md");
		writeFileSync(skill, "existing skill\n");

		const result = runFixture([process.execPath, "-e", `
			// The planted-negative check selects the parent implementation at runtime.
			const { toolsUpdateCommand } = await import(process.env.TOOL_UPDATE_MODULE ?? "./src/tool-update.ts");
			const result = await toolsUpdateCommand({ argument: "ovnfs", flags: new Map([[process.argv[2], true]]) });
			console.log(JSON.stringify(result.data));
			process.exitCode = result.code;
		`, `--${mode}`], {
			cwd: root,
			env: {
				...process.env, HOME: home, XDG_STATE_HOME: join(home, "state"), TMPDIR: home,
				OMP_KIT_OVNFS_BIN: layout === "other-launcher" ? bin : undefined,
				OMP_KIT_OVNFS_STATE: join(home, "ovnfs-state"),
				OMP_KIT_OVNFS_FAKE_RELEASE_DIR: join(home, "no-publisher"),
				OMP_KIT_OVNFS_SKILL_DST: skill, OVNFS_CALLED: called,
			},
		});
		const data = JSON.parse(new TextDecoder().decode(result.stdout));
		if (layout === "managed") {
			expect(data).toMatchObject({ overall: "MANAGED_EXTERNALLY", status: "MANAGED_EXTERNALLY", target, installed: version });
			expect(result.rc).toBe(0);
		} else {
			expect(data).toMatchObject({ overall: "REFUSED", code: "TOOL_UPDATE_BIN_UNSAFE" });
			expect(result.rc).toBe(2);
		}
		expect(existsSync(called)).toBe(false);
		expect(existsSync(`${bin}.prev`)).toBe(false);
		expect(existsSync(`${target}.prev`)).toBe(false);
		expect(readlinkSync(bin)).toBe(linkTarget);
		expect(readFileSync(target, "utf8")).toBe(binary);
		expect(readFileSync(skill, "utf8")).toBe("existing skill\n");
	} finally {
		work.cleanup();
	}
}

test("Tern-managed launcher is reported in plan mode", () => checkUpdate("plan", "managed"), fixtureDeadlineS(20) * 1000);
test("Tern-managed launcher is left to Tern in apply mode without a publisher", () => checkUpdate("apply", "managed"), fixtureDeadlineS(20) * 1000);
test("Tern-managed target does not exempt a noncanonical launcher", () => checkUpdate("apply", "other-launcher"), fixtureDeadlineS(20) * 1000);
test("Tern-managed classification rejects a similarly named versions tree", () => checkUpdate("apply", "sibling-tree"), fixtureDeadlineS(20) * 1000);
test("Tern-managed classification rejects a version link escaping the tree", () => checkUpdate("apply", "escaped-target"), fixtureDeadlineS(20) * 1000);
