/** OUTPUTSCHEMA1a control: builder, reviewer and verifier spawns each carry --output-schema plus mode/schema path. */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { buildRoleSpawnArgv } from "../../src/bead-pipeline.ts";
import { roleSchemaFileName, writeRoleSchemaFile } from "../../src/role-output-schema.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import type { PacketRole } from "../../src/bead-packet.ts";

const ROLES: readonly PacketRole[] = ["builder", "reviewer", "verifier"];

function baseSpec(promptFile: string, schemaFile?: string) {
	return {
		ompBin: "omp",
		promptFile,
		overlayFile: join(promptFile, "..", "overlay.yml"),
		cwd: join(promptFile, ".."),
		model: "m",
		label: "seat-x",
		timeoutS: 60,
		...(schemaFile === undefined ? {} : { schemaFile }),
	};
}

test("builder, reviewer and verifier argv each include the schema flags with their own schema path", () => {
	const scratch = ownedTmp("pipeline-schema-argv").path;
	for (const role of ROLES) {
		const dir = join(scratch, role);
		const schemaFile = writeRoleSchemaFile(dir, role);
		expect(schemaFile).toBe(join(dir, roleSchemaFileName(role)));
		const parsed = JSON.parse(readFileSync(schemaFile, "utf8")) as { title: string };
		expect(parsed.title).toContain(role);
		const promptFile = join(dir, "prompt.md");
		const argv = buildRoleSpawnArgv(baseSpec(promptFile, schemaFile));
		const flag = argv.indexOf("--output-schema");
		expect(flag).toBeGreaterThan(-1);
		expect(argv.slice(flag, flag + 4)).toEqual(["--output-schema", schemaFile, "--output-schema-mode", "strict"]);
		// The prompt stays the final positional: schema flags never leak past it.
		expect(argv.at(-1)).toBe(`@${promptFile}`);
		expect(flag).toBeLessThan(argv.length - 1);
	}
});

test("schema paths are per-role: one role's schema never names another role", () => {
	const scratch = ownedTmp("pipeline-schema-roles").path;
	const dirs = new Map<PacketRole, string>();
	for (const role of ROLES) dirs.set(role, writeRoleSchemaFile(join(scratch, role), role));
	expect(new Set(dirs.values()).size).toBe(ROLES.length);
	for (const role of ROLES) {
		const parsed = JSON.parse(readFileSync(dirs.get(role) as string, "utf8")) as { title: string };
		expect(parsed.title).toContain(role);
	}
});

test("no schema file means no schema flags (planning-round and schema-less spawns keep today's argv)", () => {
	const scratch = ownedTmp("pipeline-schema-bare").path;
	const promptFile = join(scratch, "prompt.md");
	const argv = buildRoleSpawnArgv(baseSpec(promptFile));
	expect(argv).not.toContain("--output-schema");
	expect(argv).not.toContain("--output-schema-mode");
	expect(argv.at(-1)).toBe(`@${promptFile}`);
});
