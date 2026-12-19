import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { composerHasText, composerTextAfterPrompt, markerInComposer } from "../../src/send.ts";

// NATIVESEND1a (ompkit-5197gm.8): proveSend no longer admits, types into,
// or presses Enter in a composer; the deferred-completion scenarios were
// removed with that path. The composer classification helpers remain in use
// by the fleet respawn sweeps, so their real-capture fixtures stay pinned.

const repoRoot = resolve(import.meta.dir, "../..");

test("composer helpers: marker match, bare prompt empty, foreign text detected", () => {
	const withMarker = ["h", "╭──", "❯ hello [kit-send-m1]"].join("\n");
	const bare = ["h", "╭──", "❯"].join("\n");
	const foreign = ["h", "╭──", "❯ someone else typed"].join("\n");
	expect(markerInComposer(withMarker, "kit-send-m1")).toBe(true);
	expect(markerInComposer(bare, "kit-send-m1")).toBe(false);
	expect(composerHasText(withMarker)).toBe(true);
	expect(composerHasText(bare)).toBe(false);
	expect(composerHasText(foreign)).toBe(true);
	expect(composerHasText("no composer here")).toBe(false);
});

/**
 * Real-capture composer fixtures (ompkit-fp72.21 item 7 fix): captured
 * 2026-10-12 via read-only tmux capture-pane of live omp-test panes, with
 * model names, paths, percentages and timings normalized to stable tokens
 * (box/border/prompt/separator/footer glyphs byte-exact). Draft bodies in
 * the draft fixtures are inserted at the real prompt line; everything else
 * (separator, footer, scrollback chrome) is verbatim capture.
 */
function realFixture(name: string): string {
	return readFileSync(join(repoRoot, "tests", "fixtures", "send", name), "utf8");
}

test("planted: real idle pane with separator and footer reads no composer text", () => {
	const idle = realFixture("omp-real-idle-footer.txt");
	expect(composerHasText(idle)).toBe(false);
	expect(composerTextAfterPrompt(idle)).toBe("");
	expect(markerInComposer(idle, "kit-send-aaaaaaaaaaaaaaaa")).toBe(false);
});

test("planted: real draft in the composer reads text", () => {
	const draft = realFixture("omp-real-draft.txt");
	expect(composerHasText(draft)).toBe(true);
	expect(composerTextAfterPrompt(draft)).toBe("human draft here");
});

test("planted: real multiline draft reads text", () => {
	const draft = realFixture("omp-real-draft-multiline.txt");
	expect(composerHasText(draft)).toBe(true);
	expect(composerTextAfterPrompt(draft)).toBe("human draft here\ncontinuation line two");
});

test("planted: scrollback tool output above an idle prompt reads no text", () => {
	const idle = realFixture("omp-real-scrollback-idle.txt");
	expect(composerHasText(idle)).toBe(false);
	expect(markerInComposer(idle, "kit-send-aaaaaaaaaaaaaaaa")).toBe(false);
});
