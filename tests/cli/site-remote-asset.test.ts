import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderSite } from "../../scripts/site/render.mjs";
import { runChecks } from "../../scripts/site/check.mjs";

const fixture = JSON.parse(readFileSync(join(process.cwd(), "scripts/site/fixtures/content.btp.json"), "utf8"));
const good = renderSite(fixture) as string;

function r09(html: string): boolean {
	const res = runChecks(html) as { failed: { code: string }[] };
	return res.failed.some((f) => f.code === "R09_REMOTE_ASSET");
}

describe("R09 remote asset", () => {
	test("a citation link is not a remote asset; the page loads nothing from it", () => {
		const html = good.replace("</body>", '<p><a href="https://github.com/example/repo">source</a></p></body>');
		expect(r09(html)).toBe(false);
	});

	test("a remote stylesheet link fires", () => {
		const html = good.replace("</head>", '<link rel="stylesheet" href="https://fonts.example-cdn.test/x.css"></head>');
		expect(r09(html)).toBe(true);
	});

	test("a remote image src fires", () => {
		const html = good.replace("</body>", '<img src="https://cdn.example-cdn.test/pixel.png" alt=""></body>');
		expect(r09(html)).toBe(true);
	});

	test("a css url() origin fires", () => {
		const html = good.replace("</style>", ".x{background:url(https://cdn.example-cdn.test/bg.png)}</style>");
		expect(r09(html)).toBe(true);
	});
});
