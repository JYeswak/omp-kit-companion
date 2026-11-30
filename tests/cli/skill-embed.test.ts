import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, realpathSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { EmbedError, hybridSearch, loadDocVectors, ollamaUrl, vectorPath } from "../../src/skill-embed.ts";
import { SkillIndex, entriesFrom, renderPlain, scanRoots } from "../../src/skill-find.ts";
import { fixtureDeadlineS, runFixtureAsync } from "./fixture-process.ts";

let base = "";
let skills = "";
let cleanup: () => void = () => {};
let server: ReturnType<typeof Bun.serve> | null = null;
let calls = 0;
let delayMs = 0;

/** Deterministic stand-in for nomic: a hashed bag of words, so cosine tracks word overlap. */
function fakeVector(text: string): number[] {
	const out = new Array<number>(32).fill(0);
	for (const word of text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)) {
		let h = 0;
		for (const char of word) h = (h * 31 + char.charCodeAt(0)) % 32;
		out[h]! += 1;
	}
	return out;
}

function startOllama(): string {
	server = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		async fetch(request) {
			calls += 1;
			if (delayMs > 0) await Bun.sleep(delayMs);
			const body = await request.json() as { input: string[] };
			return Response.json({ model: "nomic-embed-text", embeddings: body.input.map(fakeVector) });
		},
	});
	return `127.0.0.1:${server.port}`;
}

function skill(name: string, description: string, body = `# ${name}\n`): void {
	mkdirSync(join(skills, name), { recursive: true });
	writeFileSync(join(skills, name, "SKILL.md"), `---\nname: ${name}\ndescription: ${JSON.stringify(description)}\n---\n${body}`);
}

beforeEach(() => {
	const tmp = ownedTmp("skill-embed");
	cleanup = tmp.cleanup;
	base = realpathSync(tmp.path);
	skills = join(base, "skills");
	calls = 0;
	delayMs = 0;
	skill("ovnfs", "Isolated copy-on-write checkouts of any git repository");
	skill("sbh", "Disk full, low space, ballast, pressure level");
	skill("zeststream-tmp", "Scratch dir, mktemp, TMPDIR, reclaiming disk");
});
afterEach(() => {
	server?.stop(true);
	server = null;
	cleanup();
});

const entries = () => entriesFrom(scanRoots([skills])).entries;

test("document vectors are embedded once, cached by signature, and only changed skills are re-embedded", async () => {
	const env = { ...process.env, OLLAMA_HOST: startOllama() };
	const path = join(base, "cache", "v.vec.json");
	const first = await loadDocVectors(entries(), path, env);
	expect(first).toMatchObject({ embedded: 3 });
	expect(first.docs).toHaveLength(3);
	const afterFirst = calls;
	expect((await loadDocVectors(entries(), path, env)).embedded).toBe(0);
	expect(calls).toBe(afterFirst);
	skill("sbh", "Ballast files and disk pressure, rewritten wording for the herd");
	const future = new Date(Date.now() + 5000);
	utimesSync(join(skills, "sbh", "SKILL.md"), future, future);
	expect((await loadDocVectors(entries(), path, env)).embedded).toBe(1);
	expect(vectorPath("/c/index-v1-claude.json")).toBe("/c/index-v1-claude.vec.json");
});

test("fusion surfaces a skill the wording search cannot see when the embedding ranks it first", () => {
	const index = new SkillIndex(entries());
	const docs = entries().map(entry => Float32Array.from(entry.name === "sbh" ? [1, 0] : [0, 1]));
	const query = Float32Array.from([1, 0]);
	const bm25Only = index.search("zzz qqq", 3);
	expect(bm25Only.hits).toEqual([]);
	const fused = index.search("zzz qqq", 3, { docs, query });
	expect(fused.mode).toBe("hybrid");
	expect(fused.hits[0]).toMatchObject({ name: "sbh", similarity: 1 });
	expect(fused.strong).toBe(true);
});

test("hybrid search answers with the embedding path when Ollama answers in budget", async () => {
	const env = { ...process.env, OLLAMA_HOST: startOllama() };
	const index = new SkillIndex(entries());
	const { result, embed } = await hybridSearch(index, "isolated checkouts of a git repository", 3, join(base, "v.vec.json"), env);
	expect(embed.used).toBe(true);
	expect(result.mode).toBe("hybrid");
	expect(result.hits[0]?.name).toBe("ovnfs");
	expect(renderPlain(result, { skills: 3, source: "rebuilt", reason: "no-cache", age_s: 0, stale: false, excluded_hidden: 0, cache_path: "x" }, embed)).toContain("search: hybrid");
});

test("Ollama down: BM25 answers and the output says embeddings were not used and why", async () => {
	const env = { ...process.env, OLLAMA_HOST: "127.0.0.1:1" };
	const index = new SkillIndex(entries());
	const { result, embed } = await hybridSearch(index, "disk full low space", 3, join(base, "v.vec.json"), env);
	expect(embed.used).toBe(false);
	expect(embed.note).toContain("EMBED_UNREACHABLE");
	expect(result.mode).toBe("bm25");
	expect(result.hits[0]?.name).toBe("sbh");
	expect(renderPlain(result, { skills: 3, source: "rebuilt", reason: "no-cache", age_s: 0, stale: false, excluded_hidden: 0, cache_path: "x" }, embed)).toContain("BM25F only; embeddings not used (EMBED_UNREACHABLE");
});

test("a query embedding slower than the 150 ms budget falls back to BM25 and names the timeout", async () => {
	const env = { ...process.env, OLLAMA_HOST: startOllama() };
	const index = new SkillIndex(entries());
	const path = join(base, "v.vec.json");
	await loadDocVectors(index.entries, path, env);
	const warmed = (await hybridSearch(index, "scratch dir tmp", 3, path, env));
	expect(warmed.embed.used).toBe(true);
	delayMs = 600;
	const slow = await hybridSearch(index, "scratch dir tmp", 3, path, env);
	expect(slow.embed.used).toBe(false);
	expect(slow.embed.note).toContain("EMBED_TIMEOUT");
	expect(slow.result.mode).toBe("bm25");
});

test("a non-loopback OLLAMA_HOST is refused before any request is made", async () => {
	expect(() => ollamaUrl({ OLLAMA_HOST: "10.0.0.5:11434" })).toThrow(EmbedError);
	expect(ollamaUrl({})).toBe("http://127.0.0.1:11434");
	expect(ollamaUrl({ OLLAMA_HOST: "localhost:5555" })).toBe("http://127.0.0.1:5555");
	const index = new SkillIndex(entries());
	const { embed } = await hybridSearch(index, "disk", 3, join(base, "v.vec.json"), { ...process.env, OLLAMA_HOST: "evil.example:11434" });
	expect(embed.note).toContain("EMBED_NOT_LOOPBACK");
});

test("Ollama transport refuses other schemes and embedded credentials", () => {
	expect(() => ollamaUrl({ OLLAMA_HOST: "ftp://127.0.0.1:11434" })).toThrow(EmbedError);
	expect(() => ollamaUrl({ OLLAMA_HOST: "http://synthetic:fixture@127.0.0.1:11434" })).toThrow(EmbedError);
	expect(ollamaUrl({ OLLAMA_HOST: "http://[::1]:11434" })).toBe("http://[::1]:11434");
});

test("a loopback Ollama redirect falls back to BM25 without contacting its destination", async () => {
	const OLLAMA_HOST = startOllama();
	let redirects = 0;
	const redirector = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch() {
		redirects += 1;
		return new Response(null, { status: 307, headers: { Location: `http://${OLLAMA_HOST}/api/embed` } });
	} });
	try {
		const { result, embed } = await hybridSearch(new SkillIndex(entries()), "disk", 3, join(base, "redirect.vec.json"), {
			...process.env, OLLAMA_HOST: `127.0.0.1:${redirector.port}`,
		}, true);
		expect(calls).toBe(0);
		expect(redirects).toBe(1);
		expect(result.mode).toBe("bm25");
		expect(embed.note).toContain("EMBED_REDIRECT");
	} finally {
		redirector.stop(true);
	}
});

test("Ollama reaches the intended loopback service without using an ambient HTTP proxy", async () => {
	const OLLAMA_HOST = startOllama();
	let proxied = 0;
	const proxy = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch() {
		proxied += 1;
		return Response.json({ embeddings: [[0, 1]] });
	} });
	try {
		const url = `http://127.0.0.1:${proxy.port}`;
		const modulePath = join(import.meta.dir, "../../src/skill-embed.ts");
		const child = await runFixtureAsync([process.execPath, "-e",
			`import { embedBatch } from ${JSON.stringify(modulePath)}; const vectors = await embedBatch(['synthetic fixture'], ${fixtureDeadlineS(2) * 1000}); console.log(JSON.stringify(vectors.map(v => Array.from(v))));`,
		], { env: { ...process.env, OLLAMA_HOST, HTTP_PROXY: url, http_proxy: url, ALL_PROXY: url, all_proxy: url, NO_PROXY: "", no_proxy: "" } });
		expect(child.rc, Buffer.from(child.stderr).toString()).toBe(0);
		expect(proxied).toBe(0);
		expect(calls).toBe(1);
		expect(JSON.parse(Buffer.from(child.stdout).toString())[0]).toHaveLength(32);
	} finally {
		proxy.stop(true);
	}
}, fixtureDeadlineS(10) * 1000);

test("the first vector build never blocks a tool call: BM25 answers with EMBED_WARMING, then hybrid once the build lands", async () => {
	const env = { ...process.env, OLLAMA_HOST: startOllama() };
	const index = new SkillIndex(entries());
	const path = join(base, "warm.vec.json");
	delayMs = 400; // a slow first build, to make the race deterministic
	const first = await hybridSearch(index, "disk full low space", 3, path, env);
	expect(first.embed.used).toBe(false);
	expect(first.embed.note).toContain("EMBED_WARMING");
	expect(first.result.hits[0]?.name).toBe("sbh");
	delayMs = 0;
	const second = await hybridSearch(index, "disk full low space", 3, path, env, true);
	expect(second.embed).toMatchObject({ used: true });
	expect(second.result.mode).toBe("hybrid");
});
