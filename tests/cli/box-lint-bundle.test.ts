// PACKLEAF1 (ompkit-774u.9.8): the release packager bundles each shipped entrypoint with
// `Bun.build({ entrypoints, target: "bun", format: "esm", minify: false })` and requires exactly ONE
// output (scripts/package-release.ts:522-523, BOX_LINT_BUNDLE_FAILED). A reachable `with { type: "file" }`
// asset (kit-update's embedded installer, pulled in through service.ts) makes the build emit that asset
// beside box-lint.js and packaging fails. This is the fast-tier guard for that graph: box-lint's own
// import chain must stay asset-free.
import { expect, test } from "bun:test";
import { join, resolve } from "node:path";
import { fixtureDeadlineS } from "./fixture-process.ts";

const root = resolve(import.meta.dir, "../..");

test("PACKLEAF1 box-lint bundles to exactly one self-contained output, as the packager requires", async () => {
	const bundled = await Bun.build({
		entrypoints: [join(root, "scripts/box-lint.ts")],
		target: "bun",
		format: "esm",
		minify: false,
	});
	expect(bundled.success).toBe(true);
	expect(bundled.outputs.map(output => output.path.split("/").pop())).toEqual(["box-lint.js"]);
}, fixtureDeadlineS(120) * 1000);
