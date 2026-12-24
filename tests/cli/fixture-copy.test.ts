import { afterAll, expect, test } from "bun:test";
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, symlinkSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp";
import { copyTreeSync as copyTreeStrictSync } from "../../src/kitlib/copy.ts";
import { copyTreeSync } from "./fixture-copy.ts";
import { runFixture } from "./fixture-process.ts";

afterAll(() => cleanupAllOwnedTmp());

/** Every file under `root`, as sorted root-relative paths. */
function files(root: string, directory = root): string[] {
	return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
		const path = join(directory, entry.name);
		return entry.isDirectory() ? files(root, path) : [relative(root, path)];
	}).sort();
}

test("copyTreeSync refuses to overwrite an existing file or directory", () => {
	const root = ownedTmp("fixture-copy-refuse").path;
	const source = join(root, "source");
	mkdirSync(source);
	writeFileSync(join(source, "file.txt"), "new\n");

	const existingFile = join(root, "existing.txt");
	writeFileSync(existingFile, "keep\n");
	expect(() => copyTreeSync(source, existingFile)).toThrow(/destination exists/);
	expect(readFileSync(existingFile, "utf8")).toBe("keep\n");

	const existingDir = join(root, "existing-dir");
	mkdirSync(existingDir);
	expect(() => copyTreeSync(source, existingDir)).toThrow(/destination exists/);
	expect(readdirSync(existingDir)).toEqual([]);

	const destination = join(root, "copy");
	mkdirSync(destination);
	writeFileSync(join(destination, "file.txt"), "keep\n");
	expect(() => copyTreeSync(source, destination)).toThrow(/destination exists/);
	expect(readFileSync(join(destination, "file.txt"), "utf8")).toBe("keep\n");
});

test("copyTreeSync copies the write-protected __pycache__ structure with its real 0555/0444 modes", () => {
	const root = ownedTmp("fixture-copy-pycache").path;
	const source = join(root, "source"), copy = join(root, "copy");
	const top = join(source, "scripts", "__pycache__");
	const nested = join(source, "scripts", "skillpick", "__pycache__");
	mkdirSync(top, { recursive: true });
	mkdirSync(nested, { recursive: true });
	writeFileSync(join(top, "fresh_gate.cpython-312.pyc"), Buffer.from([0, 255, 10, 13]));
	writeFileSync(join(nested, "pick.cpython-312.pyc"), "compiled\n");
	chmodSync(join(top, "fresh_gate.cpython-312.pyc"), 0o444);
	chmodSync(join(nested, "pick.cpython-312.pyc"), 0o444);
	chmodSync(top, 0o555);
	chmodSync(nested, 0o555);

	copyTreeSync(source, copy);

	expect([...readFileSync(join(copy, "scripts", "__pycache__", "fresh_gate.cpython-312.pyc"))]).toEqual([0, 255, 10, 13]);
	expect(readFileSync(join(copy, "scripts", "skillpick", "__pycache__", "pick.cpython-312.pyc"), "utf8")).toBe("compiled\n");
	expect(lstatSync(join(copy, "scripts", "__pycache__")).mode & 0o7777).toBe(0o555);
	expect(lstatSync(join(copy, "scripts", "skillpick", "__pycache__")).mode & 0o7777).toBe(0o555);
	expect(lstatSync(join(copy, "scripts", "__pycache__", "fresh_gate.cpython-312.pyc")).mode & 0o7777).toBe(0o444);
	expect(lstatSync(join(copy, "scripts", "skillpick", "__pycache__", "pick.cpython-312.pyc")).mode & 0o7777).toBe(0o444);
});

test("copyTreeSync refuses special entries by default and skips only when asked", () => {
	const root = ownedTmp("fixture-copy-special-default").path;
	const destination = join(root, "device");
	expect(() => copyTreeStrictSync("/dev/null", destination)).toThrow(/\/dev\/null/);
	expect(existsSync(destination)).toBe(false);

	const warnings: string[] = [];
	const warn = console.warn;
	console.warn = (...args: unknown[]) => { warnings.push(args.map(String).join(" ")); };
	try {
		copyTreeStrictSync("/dev/null", destination, { skipSpecial: true });
	} finally {
		console.warn = warn;
	}
	expect(existsSync(destination)).toBe(false);
	expect(warnings).toEqual(["fixture copy: skipping /dev/null: is not a file, a directory or a symlink"]);
});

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

// COPYSOCKET1 (ompkit-s0wo9): a UNIX socket left in a fixture template by an earlier case aborted the
// next copy with ENOTSUP in 6 ms, and the gate read that abort as a RED assertion in 125 cases at once.
test("copyTreeSync skips and reports each socket, FIFO and device without aborting the copy", () => {
	const root = ownedTmp("fixture-copy-special").path;
	const source = join(root, "source"), copy = join(root, "copy");
	const hooks = join(source, "hooks");
	mkdirSync(hooks, { recursive: true });
	writeFileSync(join(hooks, "pre-commit"), "#!/bin/sh\n");
	writeFileSync(join(source, "top.txt"), "top\n");
	const fifoPath = join(hooks, "lease.fifo");
	const fifo = runFixture(["mkfifo", fifoPath], { cwd: hooks });
	expect(fifo.rc, new TextDecoder().decode(fifo.stderr)).toBe(0);

	const deviceCopy = join(root, "device");
	// Bind relative to the child cwd so a deep gate TMPDIR cannot overflow sun_path.
	const result = runFixture([process.execPath, "--eval", `
		import { createServer } from "node:net";
		import { copyTreeSync } from ${JSON.stringify(import.meta.resolve("./fixture-copy.ts"))};
		const server = createServer();
		const { promise, resolve, reject } = Promise.withResolvers();
		server.once("error", reject);
		server.listen("live.sock", resolve);
		await promise;
		try {
			copyTreeSync(${JSON.stringify(source)}, ${JSON.stringify(copy)});
			copyTreeSync("/dev/null", ${JSON.stringify(deviceCopy)});
		} finally {
			server.close();
		}
	`], { cwd: hooks, label: "copy special fixture entries" });
	const diagnostics = new TextDecoder().decode(result.stderr);
	expect(result.rc, diagnostics).toBe(0);
	expect(lstatSync(join(copy, "hooks")).isDirectory()).toBe(true);
	expect(readFileSync(join(copy, "hooks", "pre-commit"), "utf8")).toBe("#!/bin/sh\n");
	expect(readFileSync(join(copy, "top.txt"), "utf8")).toBe("top\n");
	expect(files(copy)).toEqual(["hooks/pre-commit", "top.txt"]);
	expect(files(root)).not.toContain("device");
	expect(diagnostics.trim().split("\n").sort()).toEqual(
		[join(hooks, "live.sock"), fifoPath, "/dev/null"]
			.map(path => `fixture copy: skipping ${path}: is not a file, a directory or a symlink`)
			.sort(),
	);
});
