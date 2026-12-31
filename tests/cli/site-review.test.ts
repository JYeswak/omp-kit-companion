import { describe, expect, jest, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

// Exception to ts-no-dynamic-import: plant-parent runs this suite with SITE_REVIEW_MODULE
// pointed at the parent commit's copy of review.mjs.
const modPath = process.env.SITE_REVIEW_MODULE ?? "../../scripts/site/review.mjs";
const { portableRenderedVisibleText, recordReceipt, showByDigest, showReceipts, sha256 } = await import(modPath);

jest.setTimeout(fixtureDeadlineS(60) * 1_000);

const page = '<!doctype html><html><body><h1>Identity-free page</h1></body></html>';
const digest = sha256(page);
const render = (over = {}) => ({ type: "render", author_session: "sess-author", page_sha256: digest, date: "2026-12-21T00:00:00Z", ...over });
const receipt = (over = {}) => ({ page_sha256: digest, reviewer_id: "seat-b", reviewer_session: "sess-b", verdict: "pass", cues: ["reads correctly"], viewports: [], date: "2026-12-21T00:00:00Z", ...over });
const store = (...reviews) => [render(), ...reviews];
const threePassing = () => store(
	receipt({ reviewer_id: "seat-b", reviewer_session: "sess-b" }),
	receipt({ reviewer_id: "seat-c", reviewer_session: "sess-c" }),
	receipt({ reviewer_id: "seat-d", reviewer_session: "sess-d" }),
);
const digestPrefix = digest.slice(0, 12);

describe("session-bound review receipts", () => {
	test("digest and page lookup pass at three distinct non-author sessions", () => {
		const receipts = threePassing();
		const p = showReceipts(receipts, page, 1);
		expect(p.ok).toBe(true);
		expect(p.passing).toBe(3);
		expect(p.distinct_sessions).toEqual(["sess-b", "sess-c", "sess-d"]);
		const d = showByDigest(receipts, digestPrefix, 1);
		expect(d.ok).toBe(true);
		expect(d.passing).toBe(3);
	});

	test("a reviewer session matching the author session is refused in both lookup modes", () => {
		const receipts = store(
			receipt({ reviewer_id: "seat-b", reviewer_session: "sess-b" }),
			receipt({ reviewer_id: "seat-c", reviewer_session: "sess-c" }),
			receipt({ reviewer_id: "seat-d", reviewer_session: "sess-author" }),
		);
		const p = showReceipts(receipts, page, 1);
		expect(p.ok).toBe(false);
		expect(p.code).toBe("R43_SAME_SESSION");
		expect(p.valid).toBe(2);
		const d = showByDigest(receipts, digestPrefix, 1);
		expect(d.ok).toBe(false);
		expect(d.code).toBe("R43_SAME_SESSION");
	});

	test("two seats sharing one reviewer session are refused in both lookup modes", () => {
		const receipts = store(
			receipt({ reviewer_id: "seat-b", reviewer_session: "sess-b" }),
			receipt({ reviewer_id: "seat-c", reviewer_session: "sess-c" }),
			receipt({ reviewer_id: "seat-d", reviewer_session: "sess-b" }),
		);
		expect(showReceipts(receipts, page, 1).code).toBe("R43_SAME_SESSION");
		expect(showByDigest(receipts, digestPrefix, 1).code).toBe("R43_SAME_SESSION");
	});

	test("a digest prefix matching two full digests is refused before counting", () => {
		const alt = digest.slice(0, -1) + (digest.endsWith("7") ? "8" : "7");
		const receipts = store(
			receipt({ reviewer_id: "seat-b", reviewer_session: "sess-b" }),
			receipt({ reviewer_id: "seat-c", reviewer_session: "sess-c" }),
			receipt({ reviewer_id: "seat-d", reviewer_session: "sess-d", page_sha256: alt }),
		);
		const d = showByDigest(receipts, digestPrefix, 1);
		expect(d.ok).toBe(false);
		expect(d.code).toBe("R43_AMBIGUOUS_DIGEST");
		expect(d.valid).toBe(0);
	});

	test("a render receipt bound to other bytes is refused in page lookup, and an unbound digest in digest lookup", () => {
		const tampered = [render({ page_sha256: "0".repeat(64) }), ...threePassing().slice(1)];
		const p = showReceipts(tampered, page, 1);
		expect(p.ok).toBe(false);
		expect(p.code).toBe("R43_TAMPERED_BINDING");
		const d = showByDigest(tampered, digestPrefix, 1);
		expect(d.ok).toBe(false);
		expect(d.code).toBe("R43_MISSING_BINDING");
	});

	test("a store with no render receipt cannot certify a page", () => {
		const noRender = threePassing().slice(1);
		expect(showReceipts(noRender, page, 1).ok).toBe(false);
		expect(showByDigest(noRender, digestPrefix, 1).code).toBe("R43_MISSING_BINDING");
	});

	test("level 1 needs three distinct sessions; duplicates from one session do not count twice", () => {
		const dupes = store(
			receipt({ reviewer_id: "seat-b", reviewer_session: "sess-b" }),
			receipt({ reviewer_id: "seat-c", reviewer_session: "sess-b" }),
		);
		const r = showReceipts(dupes, page, 1);
		expect(r.ok).toBe(false);
		expect(r.code).toBe("R43_SAME_SESSION");
		expect(r.valid).toBe(1);
	});

	test("fail verdicts never count toward the bar, even from three distinct sessions", () => {
		const receipts = store(
			receipt({ reviewer_id: "seat-b", reviewer_session: "sess-b", verdict: "fail" }),
			receipt({ reviewer_id: "seat-c", reviewer_session: "sess-c", verdict: "fail" }),
			receipt({ reviewer_id: "seat-d", reviewer_session: "sess-d", verdict: "fail" }),
		);
		const r = showReceipts(receipts, page, 1);
		expect(r.ok).toBe(false);
		expect(r.failing).toBe(3);
		expect(r.distinct_seats).toEqual([]);
	});

	test("a receipt with no cue or an invalid verdict is structurally refused", () => {
		const receipts = store(
			receipt({ reviewer_id: "seat-b", reviewer_session: "sess-b", cues: [] }),
			receipt({ reviewer_id: "seat-c", reviewer_session: "sess-c", verdict: "maybe" }),
			receipt({ reviewer_id: "seat-d", reviewer_session: "sess-d" }),
		);
		const r = showReceipts(receipts, page, 1);
		expect(r.ok).toBe(false);
		expect(r.valid).toBe(1);
	});
});

const withReviewer = async (fn) => {
	const saved = { name: process.env.AGENT_NAME, omp: process.env.OMP_SESSION_ID, claude: process.env.CLAUDE_SESSION_ID };
	process.env.AGENT_NAME = "seat-b";
	process.env.OMP_SESSION_ID = "sess-b";
	delete process.env.CLAUDE_SESSION_ID;
	try {
		return await fn();
	} finally {
		if (saved.name === undefined) delete process.env.AGENT_NAME; else process.env.AGENT_NAME = saved.name;
		if (saved.omp === undefined) delete process.env.OMP_SESSION_ID; else process.env.OMP_SESSION_ID = saved.omp;
		if (saved.claude === undefined) delete process.env.CLAUDE_SESSION_ID; else process.env.CLAUDE_SESSION_ID = saved.claude;
	}
};

const reviewedPage = '<!doctype html><html><head><meta name="rendered-by" content="seat-a"></head><body><h1>Identity-free page</h1><p>Review&nbsp; this   statement</p><div hidden>Not on the page</div></body></html>';

test("SITECUE1 visible cue records on the reviewed page", async () => {
	const tmp = ownedTmp("sitecue1-visible");
	try {
		const dir = join(tmp.path, "store");
		const out = await withReviewer(() => recordReceipt(reviewedPage, {
			verdict: "pass",
			cues: ["Review this statement"],
			viewports: ["1440x900"],
		}, dir));
		expect(out.ok).toBe(true);
		expect(out.receipt.page_sha256).toBe(sha256(reviewedPage));
		expect(out.receipt.reviewer_id).toBe("seat-b");
		expect(out.receipt.author_id).toBe("seat-a");
		expect(out.receipt.cues).toEqual(["Review this statement"]);
		expect(out.receipt.viewports).toEqual(["1440x900"]);
		const persisted = JSON.parse(readFileSync(join(dir, "receipts.json"), "utf8"));
		expect(persisted.length).toBe(1);
		expect(persisted[0].page_sha256).toBe(sha256(reviewedPage));
		expect(persisted[0].cues).toEqual(["Review this statement"]);
	} finally {
		tmp.cleanup();
	}
});

test("SITECUE1 portable visible-text model keeps visible cues and refuses hidden DOM", () => {
	const desktop = { width: 1440, height: 900, label: "1440x900" };
	const narrow = { width: 500, height: 900, label: "500x900" };
	const visible = portableRenderedVisibleText(reviewedPage, [desktop]);
	expect(visible.ok).toBe(true);
	expect(visible.texts[0]).toContain("Review this statement");
	expect(visible.texts[0]).not.toContain("Not on the page");
	const styledPage = `<!doctype html><html><head><style>.gone{display:none} @media (max-width: 600px){.narrow{display:none}}</style></head><body>
		<h1>Visible heading</h1><p>This paragraph is visible.</p>
		<p class="gone">Class hidden cue</p><p class="narrow">Narrow hidden cue</p>
		<div hidden>Hidden attribute cue</div><p style="display:none">Display none cue</p>
		<p style="visibility:hidden">Visibility hidden cue</p><p style="opacity:0">Opacity zero cue</p>
		<script>const cue = "Script text cue";</script><!-- Comment cue --><div title="Attribute cue"></div>
	</body></html>`;
	const wideText = portableRenderedVisibleText(styledPage, [desktop]);
	const narrowText = portableRenderedVisibleText(styledPage, [narrow]);
	expect(wideText.ok).toBe(true);
	expect(narrowText.ok).toBe(true);
	expect(wideText.texts[0]).toContain("This paragraph is visible.");
	expect(wideText.texts[0]).toContain("Narrow hidden cue");
	expect(narrowText.texts[0]).not.toContain("Narrow hidden cue");
	for (const cue of ["Class hidden cue", "Hidden attribute cue", "Display none cue", "Visibility hidden cue", "Opacity zero cue", "Script text cue", "Comment cue", "Attribute cue"]) {
		expect(wideText.texts[0]).not.toContain(cue);
	}
	const unknown = portableRenderedVisibleText('<html><body><style>.x{display:var(--hidden)}</style><p class="x">Unknown cascade</p></body></html>', [desktop]);
	expect(unknown.ok).toBe(false);
	expect(unknown.code).toBe("RENDER_UNAVAILABLE");
});

test("SITECUE1 absent or hidden cue refuses with CUE_NOT_RENDERED", async () => {
	const tmp = ownedTmp("sitecue1-hidden");
	try {
		const hiddenPage = `<!doctype html><html><head><meta name="rendered-by" content="seat-a"></head><body>
			<h1>Visible heading</h1><p>This paragraph is visible.</p>
			<div hidden>Hidden attribute cue</div>
			<p style="display:none">Display none cue</p>
			<p style="visibility:hidden">Visibility hidden cue</p>
			<p style="opacity:0">Opacity zero cue</p>
			<script>const cue = "Script text cue";</script>
			<!-- Comment cue -->
			<div title="Attribute cue" data-cue="Attribute cue"></div>
		</body></html>`;
		const refused = [
			"Absent cue",
			"Hidden attribute cue",
			"Display none cue",
			"Visibility hidden cue",
			"Opacity zero cue",
			"Script text cue",
			"Comment cue",
			"Attribute cue",
		];
		const dir = join(tmp.path, "store");
		for (const cue of refused) {
			const out = await withReviewer(() => recordReceipt(hiddenPage, {
				verdict: "pass",
				cues: [cue],
				viewports: ["1440x900"],
			}, dir));
			expect(out.ok).toBe(false);
			expect(out.code).toBe("CUE_NOT_RENDERED");
		}
		expect(existsSync(join(dir, "receipts.json"))).toBe(false);
	} finally {
		tmp.cleanup();
	}
});
