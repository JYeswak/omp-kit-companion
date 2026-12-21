import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

afterAll(cleanupAllOwnedTmp);

test("loop template resolves from release root", async () => {
	const owned = ownedTmp("selfdrive-release-asset");
	try {
		const moduleDir = join(owned.path, "export", "src");
		mkdirSync(moduleDir, { recursive: true });
		// A packaged tree has no source-relative loop/ directory.
		expect(existsSync(join(moduleDir, "..", "loop", "TEMPLATE.md"))).toBe(false);
		const releaseRoot = join(owned.path, "prefix", "releases", "v-test");
		mkdirSync(join(releaseRoot, "loop"), { recursive: true });
		const template = join(releaseRoot, "loop", "TEMPLATE.md");
		const stages = join(releaseRoot, "loop", "STAGES.md");
		writeFileSync(template, "template from release root\n");
		writeFileSync(stages, "stages from release root\n");
		// Dynamic import keeps a missing release-root resolver failure on this named test.
		const module = await import("../../src/selfdrive.ts") as {
			resolveSelfdriveLoopPaths?: (options: { releaseRoot?: string; moduleDir?: string }) => { templatePath: string; stagesPath: string };
		};
		expect(typeof module.resolveSelfdriveLoopPaths).toBe("function");
		const resolved = module.resolveSelfdriveLoopPaths!({ releaseRoot, moduleDir });
		expect(resolved.templatePath).toBe(realpathSync(template));
		expect(resolved.stagesPath).toBe(realpathSync(stages));
		expect(existsSync(resolved.templatePath)).toBe(true);
		expect(resolved.templatePath.startsWith(realpathSync(releaseRoot))).toBe(true);
	} finally { owned.cleanup(); }
}, fixtureDeadlineS() * 1000);
