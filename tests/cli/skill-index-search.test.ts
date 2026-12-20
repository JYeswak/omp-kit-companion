import { expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type SkillSearchExtension from "../../extensions/skill-search.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

type SearchTool = {
	name: string;
	execute(id: string, params: { query: string; limit: number }): Promise<{ content: { text: string }[] }>;
};

const chain: unknown = new Proxy(() => undefined, { get: () => chain, apply: () => chain });

function fakeOmp(base: string): string {
	const skills = ([
		["ovnfs", "Isolated copy-on-write checkouts of any folder or git repository"],
		["sbh", "Disk full, low space, ballast, pressure level"],
	] as const).map(([name, description]) => {
		const baseDir = join(base, "skills", name);
		mkdirSync(baseDir, { recursive: true });
		const filePath = join(baseDir, "SKILL.md");
		writeFileSync(filePath, `---\nname: ${name}\ndescription: ${JSON.stringify(description)}\n---\n# ${name}\n`);
		return { name, description, filePath, baseDir, source: "agents:user", hide: true };
	});
	const path = join(base, "omp-fake");
	writeFileSync(path, `#!/bin/sh\ncat <<'OMP_SKILLS'\n${JSON.stringify({ skills })}\nOMP_SKILLS\n`);
	chmodSync(path, 0o755);
	return path;
}

test("SKILLINDEXSEARCH ranks native skills without calling Ollama", async () => {
	const override = process.env.SKILL_SEARCH_MODULE && resolve(process.env.SKILL_SEARCH_MODULE);
	const planted = join(import.meta.dir, "../../extensions/skill-search.plant-parent.ts");
	const modulePath = override && existsSync(override) ? override : existsSync(planted) ? planted : "../../extensions/skill-search.ts";
	// A planted run loads the parent's extension instead of the checkout's.
	const { default: skillSearch }: { default: typeof SkillSearchExtension } = await import(modulePath);
	const keys = ["HOME", "XDG_CACHE_HOME", "XDG_STATE_HOME", "OMP_PROFILE", "PI_PROFILE", "PI_CODING_AGENT_DIR", "OMP_KIT_OMP", "OLLAMA_HOST"];
	const saved = keys.map(key => [key, process.env[key]] as const);
	const tmp = ownedTmp("skill-index-search");
	let requests = 0;
	try {
		const base = realpathSync(tmp.path);
		delete process.env.OMP_PROFILE;
		delete process.env.PI_PROFILE;
		delete process.env.PI_CODING_AGENT_DIR;
		process.env.HOME = join(base, "home");
		process.env.XDG_CACHE_HOME = join(base, "cache");
		process.env.XDG_STATE_HOME = join(base, "state");
		process.env.OMP_KIT_OMP = fakeOmp(base);
		const server = Bun.serve({
			hostname: "127.0.0.1",
			port: 0,
			async fetch(request) {
				if (new URL(request.url).pathname !== "/api/embed") return new Response(null, { status: 404 });
				requests += 1;
				const { input } = await request.json() as { input: string[] };
				return Response.json({ embeddings: input.map(() => [1, 0]) });
			},
		});
		try {
			process.env.OLLAMA_HOST = `127.0.0.1:${server.port}`;
			let tool: SearchTool | undefined;
			skillSearch({ zod: chain, registerTool: (definition: SearchTool) => { if (definition.name === "skill_search") tool = definition; } } as never);
			if (!tool) throw new Error("skill_search was not registered");
			const result = await tool.execute("native-search", { query: "isolated checkout of a git repository", limit: 1 });
			if (requests > 0) throw new Error("SKILLINDEXSEARCH planted RED: skill_search called Ollama embeddings");
			expect(result.content[0]?.text).toContain("skill://ovnfs");
		} finally {
			await server.stop(true);
		}
	} finally {
		for (const [key, value] of saved) if (value === undefined) delete process.env[key]; else process.env[key] = value;
		tmp.cleanup();
	}
}, fixtureDeadlineS(10) * 1000);
