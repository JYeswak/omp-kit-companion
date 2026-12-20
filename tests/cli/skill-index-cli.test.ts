import { expect, test } from "bun:test";
import { existsSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import type * as SkillsCli from "../../src/skills-cli.ts";

test("SKILLINDEXCLI: default skills find ranks local skills without embedding requests", async () => {
	const override = process.env.SKILLS_CLI_MODULE;
	const sibling = resolve(import.meta.dir, "../../src/skills-cli.plant-parent.ts");
	// A planted replay loads the parent handler instead of the candidate handler.
	const { SKILLS_COMMAND, skillsFindCommand }: typeof SkillsCli = await import(
		override && existsSync(override) ? resolve(override) : existsSync(sibling) ? sibling : "../../src/skills-cli.ts"
	);
	const command = SKILLS_COMMAND.subcommands?.find(item => item.name === "find");
	if (!command) throw new Error("Missing skills find command");

	const tmp = ownedTmp("skill-index-cli");
	try {
		const base = realpathSync(tmp.path);
		const root = join(base, "skills");
		for (const [name, description] of [
			["orchard-inventory", "Reconcile orchard inventory after apple harvest"],
			["watercolor", "Mix pigments for painting with watercolor"],
		]) {
			const dir = join(root, name);
			mkdirSync(dir, { recursive: true });
			writeFileSync(join(dir, "SKILL.md"), `---\nname: ${name}\ndescription: ${description}\n---\n`);
		}

		let requests = 0;
		const previousHost = process.env.OLLAMA_HOST;
		const server = Bun.serve({
			hostname: "127.0.0.1",
			port: 0,
			async fetch(request) {
				if (new URL(request.url).pathname !== "/api/embed") return new Response(null, { status: 404 });
				requests += 1;
				const { input } = await request.json() as { input: string[] };
				return Response.json({ model: "nomic-embed-text", embeddings: input.map(() => [1, 0]) });
			},
		});
		try {
			process.env.OLLAMA_HOST = `127.0.0.1:${server.port}`;
			const result = await skillsFindCommand({
				command, parent: SKILLS_COMMAND, argument: "orchard inventory apple harvest",
				flags: new Map([["--root", root], ["--cache", join(base, "index.json")]]),
				json: true, robot: false,
			});
			if (requests > 0) throw new Error("SKILLINDEXCLI planted RED: default skills find called Ollama embeddings");
			expect(requests).toBe(0);
			expect(result.code).toBe(0);
			const { hits } = result.data;
			expect(Array.isArray(hits) ? hits[0] : undefined).toMatchObject({ name: "orchard-inventory" });
		} finally {
			if (previousHost === undefined) delete process.env.OLLAMA_HOST;
			else process.env.OLLAMA_HOST = previousHost;
			await server.stop(true);
		}
	} finally {
		tmp.cleanup();
	}
});
