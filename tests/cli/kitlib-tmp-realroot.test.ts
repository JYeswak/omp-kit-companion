import { expect, test } from "bun:test";
import { mkdirSync, realpathSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";

// plant-parent.sh supplies the old chooser for the regression's negative control.
const { localScratchRoot } = await import(process.env.KITLIB_TMP_MODULE ?? "../../src/kitlib/tmp.ts");

function withLinkedRoot(check: (target: string, link: string) => void): void {
	const scratch = ownedTmp("kitlib-tmp-realroot");
	try {
		const root = realpathSync(scratch.path);
		const target = join(root, "target");
		const link = join(root, "link");
		mkdirSync(target);
		symlinkSync(target, link, "dir");
		check(target, link);
	} finally {
		scratch.cleanup();
	}
}

test("SCRATCHREAL1 a moved fallback root is canonical", () => {
	withLinkedRoot((target, link) => {
		const preferred = dirname(link);
		const chosen = localScratchRoot(preferred, {
			fallbacks: [link],
			hostile: (root: string) => root === preferred,
		});
		expect(chosen.root).toBe(target);
	});
});

test("SCRATCHREAL1 canonicalizes a symlinked preferred root", () => {
	withLinkedRoot((target, link) => {
		const chosen = localScratchRoot(link);
		expect(chosen.root).toBe(target);
	});
});
