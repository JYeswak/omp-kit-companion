import { afterAll, expect, test } from "bun:test";
import { chmodSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, symlinkSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp";
import { copyTreeSync } from "./fixture-copy.ts";

afterAll(() => cleanupAllOwnedTmp());

/** Every file under `root`, as sorted root-relative paths. */
function files(root: string, directory = root): string[] {
	return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
		const path = join(directory, entry.name);
		return entry.isDirectory() ? files(root, path) : [relative(root, path)];
	}).sort();
}

test("copyTreeSync copies nested directories, file modes and symlinks as they are", () => {
	const root = ownedTmp("fixture-copy").path;
	const source = join(root, "source"), copy = join(root, "copy");
	mkdirSync(join(source, "outer", "inner"), { recursive: true });
	writeFileSync(join(source, "top.txt"), "top\n");
	writeFileSync(join(source, "outer", "inner", "deep.bin"), Buffer.from([0, 255, 10, 13]));
	writeFileSync(join(source, "outer", "run.sh"), "#!/bin/sh\n");
	chmodSync(join(source, "outer", "run.sh"), 0o755);
	writeFileSync(join(source, "outer", "private.txt"), "private\n");
	chmodSync(join(source, "outer", "private.txt"), 0o600);
	symlinkSync("inner/deep.bin", join(source, "outer", "link"));
	symlinkSync("../missing", join(source, "outer", "dangling"));

	copyTreeSync(source, copy);

	expect(files(copy)).toEqual(["outer/dangling", "outer/inner/deep.bin", "outer/link", "outer/private.txt", "outer/run.sh", "top.txt"]);
	expect(readFileSync(join(copy, "top.txt"), "utf8")).toBe("top\n");
	expect([...readFileSync(join(copy, "outer", "inner", "deep.bin"))]).toEqual([0, 255, 10, 13]);
	expect(lstatSync(join(copy, "outer", "run.sh")).mode & 0o7777).toBe(0o755);
	expect(lstatSync(join(copy, "outer", "private.txt")).mode & 0o7777).toBe(0o600);
	expect(lstatSync(join(copy, "outer", "link")).isSymbolicLink()).toBe(true);
	expect(readlinkSync(join(copy, "outer", "link"))).toBe("inner/deep.bin");
	expect(readlinkSync(join(copy, "outer", "dangling"))).toBe("../missing");
});

test("copyTreeSync copies this checkout's src/ byte for byte", () => {
	const source = resolve(import.meta.dir, "../../src");
	const copy = join(ownedTmp("fixture-copy").path, "src");
	copyTreeSync(source, copy);
	const copied = files(copy);
	expect(copied).toEqual(files(source));
	expect(copied).toContain("fleet-guard/custody.ts");
	for (const file of copied)
		if (!readFileSync(join(copy, file)).equals(readFileSync(join(source, file)))) throw new Error("copy differs from source: " + file);
});
