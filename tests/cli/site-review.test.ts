import { describe, expect, test } from "bun:test";
import { showByDigest, showReceipts, sha256 } from "../../scripts/site/review.mjs";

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
