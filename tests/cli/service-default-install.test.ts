import { afterAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { applyActivationManifest } from "../../src/activation.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";

const base = realpathSync(ownedTmp("service-default-install").path);
afterAll(() => rmSync(base, { recursive: true, force: true }));
const sha = (bytes: Buffer | string): string => createHash("sha256").update(bytes).digest("hex");

function fixtureDirs(tag: string): { root: string; home: string; stateRoot: string } {
	const root = join(base, `${tag}-root`);
	const home = join(base, `${tag}-home`);
	mkdirSync(join(root, "rules"), { recursive: true });
	mkdirSync(join(root, "rules-fleet"), { recursive: true });
	mkdirSync(home, { recursive: true });
	const rule = "# Rule\n";
	const fleetRule = "# Fleet rule\n";
	writeFileSync(join(root, "rules", "foo.md"), rule);
	writeFileSync(join(root, "rules-fleet", "bar.md"), fleetRule);
	writeFileSync(join(root, "MANIFEST.tsv"), `name\tsha256\tclass\tpack\nfoo\t${sha(rule)}\ttripwire\t1234567\n`);
	writeFileSync(join(root, "MANIFEST.fleet.tsv"), `name\tsha256\tclass\tpack\nbar\t${sha(fleetRule)}\ttripwire\t1234567\n`);
	writeFileSync(join(root, "package.json"), JSON.stringify({ version: "9.9.9", omp: { extensions: [], notLoadedExtensions: {} } }));
	return { root, home, stateRoot: join(home, ".local", "state", "omp-kit") };
}

test("AUTOVERIFY1-default-install: ordinary install/update path installs close-pass with no operator closePass config", async () => {
	const service = await import(process.env.SERVICE_MODULE ?? "../../src/service.ts") as typeof import("../../src/service.ts");
	const job = service.KNOWN_JOBS["close-pass"];
	expect(job).toBeDefined();
	expect(job).toMatchObject({ name: "close-pass", label: "com.omp-kit.close-pass", intervalSeconds: 300, lockedRun: true });
	expect(job!.commandConfigKey).toBeUndefined();
	expect(service.defaultInstallJobs().map(entry => entry.name)).toContain("close-pass");
	const rendered = service.renderLaunchdPlist("/fixture/home", job!, "/fixture/home/.local/bin/omp-kit", null);
	expect(rendered.text).toContain("<string>service</string>\n\t\t<string>run</string>\n\t\t<string>close-pass</string>");

	const { root, home, stateRoot } = fixtureDirs("fresh");
	const calls: string[][] = [];
	const okEnvelope = (name: string) => JSON.stringify({ ok: true, tool_version: "0.2.250",
		data: { backup: null, changed: true, detail: "Installed and loaded.", job: name, label: `com.omp-kit.${name}`, ok: true, overall: "CHANGED" },
		meta: { schema_version: "1", verification: "UNVERIFIED" }, warnings: [], commands: [], errors: [] });
	const unconfigured = JSON.stringify({ ok: false, tool_version: "0.2.250", data: { job: "close-pass", overall: "FINDINGS" },
		meta: { schema_version: "1", verification: "UNVERIFIED" }, warnings: [], commands: [],
		errors: [{ code: "CLOSE_PASS_UNCONFIGURED", message: "close-pass has no usable command: no closePass key", remediation: 'Add "closePass" to fleet-watch.json' }] });
	const result = await applyActivationManifest({
		root, home, stateRoot, binary: "/nonexistent/omp-kit",
		exec: async (argv) => {
			calls.push([...argv]);
			const name = argv[3] ?? "";
			const jobForCall = service.KNOWN_JOBS[name];
			if (name === "close-pass" && jobForCall?.commandConfigKey !== undefined) return { exit: 2, stdout: unconfigured, stderr: "" };
			return { exit: 0, stdout: okEnvelope(name), stderr: "" };
		},
		hookIo: { repos: () => [], kitRoot: () => "/nonexistent-kit", digest: () => null, hooksDir: () => ({ dir: null, config: null, tracked: false }),
			check: async () => ({ rc: 0, output: "" }), hasKitMembers: () => false, pullRepos: () => [],
			runInstaller: () => ({ ok: true, detail: "fake" }) },
	});
	const installCall = calls.find(argv => argv.includes("service") && argv.includes("install") && argv.includes("close-pass"));
	expect(installCall).toBeDefined();
	expect(result.servicesApplied).toContain("close-pass");
	expect(result.skipped.some(entry => entry.item === "service:close-pass")).toBe(false);
	expect(result.failed.some(entry => entry.item === "service:close-pass")).toBe(false);
});
