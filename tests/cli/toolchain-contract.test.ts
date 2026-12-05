// TOOLCHAIN1 (ompkit-lutir): repository conventions that AGENTS.md used to state as prose and a fresh
// agent could silently break: no runtime npm dependencies, a stdlib-only Python installer, and no
// parallel `*_v2` / `*_new` / `*_copy` modules. This suite scans a whole scope instead of importing one
// file, so it declares that scope here and the selector runs it whenever a file in it changes.
// AFFECTED-SCAN: package.json installer/** src/** scripts/** extensions/**
import { expect, test } from "bun:test";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { runFixture } from "./fixture-process.ts";

const REPO_ROOT = resolve(import.meta.dir, "../..");
const utf8 = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

const RUNTIME_DEPENDENCY_FIELDS = ["dependencies", "optionalDependencies", "peerDependencies", "bundledDependencies", "bundleDependencies"];

/** The runtime dependency fields of a package.json that declare anything. devDependencies are build-time and not judged. */
function runtimeDependencyFields(pkg: Record<string, unknown>): string[] {
	return RUNTIME_DEPENDENCY_FIELDS.filter((field) => {
		const value = pkg[field];
		if (Array.isArray(value)) return value.length > 0;
		return value !== null && typeof value === "object" && Object.keys(value as object).length > 0;
	});
}

/** `foo_v2.ts`, `foo-new.sh`, `foo_copy.py`, `foo.copy.py`; a dotted data-format version such as `events.v1.json` is a schema name, not a copy. */
const PARALLEL_MODULE_NAME = /(?:[_-](?:v\d+|new|copy)|\.copy)(?=\.[^./]+$)/;

function parallelModules(paths: readonly string[]): string[] {
	return paths.filter((path) => PARALLEL_MODULE_NAME.test(path.slice(path.lastIndexOf("/") + 1)));
}

function filesUnder(root: string, rel: string): string[] {
	const out: string[] = [];
	for (const entry of readdirSync(join(root, rel), { withFileTypes: true })) {
		const child = `${rel}/${entry.name}`;
		if (entry.isDirectory()) {
			if (entry.name !== "node_modules" && entry.name !== "__pycache__") out.push(...filesUnder(root, child));
		} else if (entry.isFile()) out.push(child);
	}
	return out;
}

/** Reads each file's imports and prints `<file> <module>` for every top-level module that is not Python standard library. */
const NON_STDLIB_IMPORTS = `
import ast, importlib.util, os, sys, sysconfig
std = os.path.realpath(sysconfig.get_paths()["stdlib"])
for path in sys.argv[1:]:
    with open(path, encoding="utf-8") as handle:
        tree = ast.parse(handle.read(), path)
    for node in ast.walk(tree):
        names = []
        if isinstance(node, ast.Import):
            names = [alias.name for alias in node.names]
        elif isinstance(node, ast.ImportFrom) and node.level == 0 and node.module:
            names = [node.module]
        for name in names:
            top = name.split(".")[0]
            if top in sys.builtin_module_names:
                continue
            spec = importlib.util.find_spec(top)
            origin = getattr(spec, "origin", None)
            if spec is None:
                print(path, top)
            elif origin not in (None, "frozen", "built-in") and (not os.path.realpath(origin).startswith(std) or "site-packages" in origin):
                print(path, top)
`;

function nonStdlibImports(cwd: string, files: readonly string[]): string[] {
	if (files.length === 0) return [];
	const result = runFixture(["python3", "-I", "-B", "-c", NON_STDLIB_IMPORTS, ...files], { cwd, label: "python-stdlib-imports" });
	expect({ rc: result.rc, stderr: utf8(result.stderr) }).toEqual({ rc: 0, stderr: "" });
	return utf8(result.stdout).split("\n").filter((line) => line !== "");
}

test("runtime npm dependencies: a planted dependency is found, devDependencies and an empty map are not, and the repo declares none", () => {
	expect(runtimeDependencyFields({ name: "x", dependencies: { "left-pad": "1.3.0" } })).toEqual(["dependencies"]);
	expect(runtimeDependencyFields({ name: "x", optionalDependencies: { fsevents: "2.3.3" }, peerDependencies: { react: "19" } })).toEqual(["optionalDependencies", "peerDependencies"]);
	expect(runtimeDependencyFields({ name: "x", dependencies: {}, devDependencies: { typescript: "5.9.3" } })).toEqual([]);
	const pkg = JSON.parse(readFileSync(join(REPO_ROOT, "package.json"), "utf8")) as Record<string, unknown>;
	expect(runtimeDependencyFields(pkg)).toEqual([]);
});

test("parallel modules: planted *_v2, *-new and *.copy names are found, lookalikes are not, and the code trees have none", () => {
	expect(parallelModules(["src/cli_v2.ts", "scripts/land-new.sh", "installer/install.copy.py", "extensions/guard_v10.ts"]))
		.toEqual(["src/cli_v2.ts", "scripts/land-new.sh", "installer/install.copy.py", "extensions/guard_v10.ts"]);
	expect(parallelModules(["src/new-user.ts", "src/review.ts", "scripts/renew.sh", "src/v2/index.ts", "src/copyright.ts", "src/cc-events.v1.json"])).toEqual([]);
	const files = ["src", "scripts", "extensions", "installer"].flatMap((dir) => filesUnder(REPO_ROOT, dir));
	expect(files.length).toBeGreaterThan(50);
	expect(parallelModules(files)).toEqual([]);
});

test("installer: a planted third-party import is found, standard-library imports are not, and every installer .py is stdlib-only", () => {
	const dir = ownedTmp("toolchain-contract").path;
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, "planted.py"), "import json, os.path\nimport zz_kit_not_a_stdlib_module\nfrom zz_other_third_party.sub import thing\n");
	writeFileSync(join(dir, "control.py"), "import json, os.path, hashlib\nfrom urllib.request import urlopen\nfrom . import sibling\n");
	expect(nonStdlibImports(dir, ["planted.py"])).toEqual(["planted.py zz_kit_not_a_stdlib_module", "planted.py zz_other_third_party"]);
	expect(nonStdlibImports(dir, ["control.py"])).toEqual([]);
	const installerPy = readdirSync(join(REPO_ROOT, "installer")).filter((name) => name.endsWith(".py")).map((name) => `installer/${name}`);
	expect(installerPy.length).toBeGreaterThan(0);
	expect(nonStdlibImports(REPO_ROOT, installerPy)).toEqual([]);
});
