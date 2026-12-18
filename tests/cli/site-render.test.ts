import { describe, expect, test } from "bun:test";

// Dynamic import only for the plant-parent seam: scripts/plant-parent.sh sets this env var to the
// parent copy of render.mjs so the planted-negative box exercises the before-change renderer.
const modPath = process.env.SITE_RENDER_MODULE ?? "../../scripts/site/render.mjs";
const { renderSite } = await import(modPath);

const content = () => ({
	site: { title: "Determinism probe page", description: "one page" },
	sections: [
		{
			archetype: "opener",
			eyebrow: "chapter one",
			h2: "The renderer keeps no host identity",
			lede: "The same content renders the same bytes on every seat.",
		},
	],
});

function renderWith(env: Record<string, string | undefined>): string {
	const saved: Record<string, string | undefined> = {};
	for (const k of Object.keys(env)) {
		saved[k] = process.env[k];
		if (env[k] === undefined) delete process.env[k];
		else process.env[k] = env[k];
	}
	try {
		return renderSite(content()) as string;
	} finally {
		for (const k of Object.keys(env)) {
			if (saved[k] === undefined) delete process.env[k];
			else process.env[k] = saved[k];
		}
	}
}

describe("REPROXM1 site render carries no host identity", () => {
	test("REPROXM1-render identical bytes regardless of AGENT_NAME, HOSTNAME, USER, HOME, TZ or locale", () => {
		const a = renderWith({
			AGENT_NAME: "SeatA",
			HOSTNAME: "studio",
			USER: "alice",
			HOME: "/Users/alice",
			TZ: "America/New_York",
			LC_ALL: "en_US.UTF-8",
			LANG: "en_US.UTF-8",
		});
		const b = renderWith({
			AGENT_NAME: "SeatB",
			HOSTNAME: "brain",
			USER: "bob",
			HOME: "/Users/bob",
			TZ: "Pacific/Auckland",
			LC_ALL: "de_DE.UTF-8",
			LANG: "de_DE.UTF-8",
		});
		const c = renderWith({
			AGENT_NAME: undefined,
			HOSTNAME: undefined,
			USER: undefined,
			HOME: undefined,
			TZ: undefined,
			LC_ALL: undefined,
			LANG: undefined,
		});
		expect(a).toBe(b);
		expect(a).toBe(c);
		expect(a).not.toContain("rendered-by");
		expect(a).not.toContain("SeatA");
		expect(a).not.toContain("SeatB");
	});
});
