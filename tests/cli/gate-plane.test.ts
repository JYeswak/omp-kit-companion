import { expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createFlywheelHost } from "../fleet-guard/kit-flywheel-host.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { run } from "../../src/kitlib/run.ts";
import { inspectAgentBrShimPath, inspectGatePlane, projectAgentBrShimPath } from "../../src/gate-plane.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";

const kitRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const scripts = join(kitRoot, "scripts");
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const driver = [
	"import json, os, sys",
	"sys.path.insert(0, os.environ['BR_GATEPLANE_SCRIPTS'])",
	"import kitlib_run",
	"result = kitlib_run.run(sys.argv[1:], deadline_s=30, cwd=os.environ['BR_SHIM_PROJECT'], env=dict(os.environ))",
	"print(json.dumps({'rc': result.rc, 'stdout': result.stdout.decode('utf-8', 'replace'), 'stderr': result.stderr.decode('utf-8', 'replace'), 'timed_out': result.timed_out}, separators=(',', ':')))",
].join("\n");

type BrResult = { rc: number | null; stdout: string; stderr: string; timed_out: boolean };

async function runPythonBr(project: string, env: Record<string, string | undefined>, argv: string[]): Promise<BrResult> {
	const childEnv = Object.fromEntries(Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined));
	const outer = await run(["python3", "-c", driver, ...argv], { cwd: project, deadline_s: 45, env: childEnv });
	if (outer.rc !== 0 || outer.timed_out) throw new Error(`Python kitlib runner failed rc=${outer.rc} timeout=${outer.timed_out}: ${decode(outer.stderr)}${decode(outer.stdout)}`);
	return JSON.parse(decode(outer.stdout)) as BrResult;
}

function fixtureBr(rows: Record<string, Record<string, unknown>>): string {
	const cases = Object.entries(rows).map(([id, row]) => `\t\t${id}) printf '%s\\n' '${JSON.stringify(row)}' ;;`).join("\n");
	return `#!/bin/sh\nset -eu\ncase "\${1:-}" in\n\tshow)\n\t\tcase "\${2:-}" in\n${cases}\n\t\t*) exit 2 ;;\n\t\tesac\n\t\t;;\n\tlist) printf '%s\\n' '{"issues":[]}' ;;\n\tupdate) printf '%s\\n' "$*" >> "$BR_GATEPLANE_MARKER" ;;\n\tcreate) printf '%s\\n' "$*" >> "$BR_GATEPLANE_MARKER"; printf '%s\\n' '{"id":"created"}' ;;\n\t*) exit 2 ;;\nesac\n`;
}

type SeatLayout = "source" | "installed-release";

function fixtureShim(base: string, layout: SeatLayout): string {
	if (layout === "source") return join(scripts, "br-shim.sh");
	const installedScripts = join(base, "release", "scripts");
	mkdirSync(installedScripts, { recursive: true });
	for (const name of readdirSync(scripts)) {
		if (name !== "br-shim.sh") symlinkSync(join(scripts, name), join(installedScripts, name));
	}
	const shim = join(installedScripts, "br-shim.sh");
	writeFileSync(shim, readFileSync(join(scripts, "br-shim.sh")), { mode: 0o755 });
	return shim;
}

test.each(["source", "installed-release"] as const)("GATEPLANE1: %s session-start PATH makes Python br enforce review, claim, and create on owned fixtures", async (layout: SeatLayout) => {
	const owned = ownedTmp("gateplane1-test", { bead: "ompkit-fp72.135.3.82" });
	try {
		const base = owned.path;
		const home = join(base, "home");
		const bindir = join(home, ".local", "share", "omp-kit", "agent-bin");
		const project = join(base, "fixture-project");
		const beads = join(project, ".beads");
		const fakebin = join(base, "fakebin");
		const state = join(base, "state");
		const database = join(beads, "beads.db");
		const marker = join(base, "mutations.log");
		const fleetConfig = join(base, "fleet-watch.json");
		const agent = "GateProbe";
		const description = "WHAT: exercise the gate. WHY: catch Python path bypass.";
		const replayable = "- [ ] [a] [build] fixture is readable `true` -> rc 0; planted negative: broken fixture is refused";
		const unreplayable = "- [ ] [a] [build] fixture is valid; planted negative: missing command is refused";
		const now = new Date().toISOString();
		const rows = {
			"review-unticked": { id: "review-unticked", title: "Review fixture", status: "open", priority: 2, issue_type: "task", labels: ["gate"], description, acceptance_criteria: replayable, created_at: now, dependencies: [] },
			"claim-unreplayable": { id: "claim-unreplayable", title: "Claim fixture", status: "open", priority: 2, issue_type: "task", labels: ["gate"], description, acceptance_criteria: unreplayable, created_at: now, dependencies: [] },
		};
		mkdirSync(bindir, { recursive: true });
		mkdirSync(beads, { recursive: true });
		mkdirSync(fakebin, { recursive: true });
		mkdirSync(state, { recursive: true });
		writeFileSync(database, "");
		writeFileSync(marker, "");
		writeFileSync(fleetConfig, JSON.stringify({ sessions: [] }));
		const fakeBr = join(fakebin, "br");
		writeFileSync(fakeBr, fixtureBr(rows));
		chmodSync(fakeBr, 0o755);
		// Keep native claim admission on this candidate, not an older installed CLI. The shim also reads
		// Board reservations through `omp-kit`, so this candidate answers that verb itself and forwards
		// every other verb to the real CLI.
		const cleanReservations = JSON.stringify({ ok: true, data: { overall: "OK", channel: "fixture", holds: [] } });
		writeFileSync(join(fakebin, "omp-kit"), `#!${process.execPath}
const args = process.argv.slice(2);
if (args[0] === "reservations") {
	console.log(${JSON.stringify(cleanReservations)});
} else {
	const { runCli } = await import(${JSON.stringify(join(kitRoot, "src/cli.ts"))});
	process.exitCode = await runCli(args);
}
`, { mode: 0o755 });
		symlinkSync(fixtureShim(base, layout), join(bindir, "br"));

		const originalPath = process.env.PATH ?? "";
		const env: Record<string, string | undefined> = {
			...process.env,
			HOME: home,
			AGENT_NAME: agent,
			BR_REAL: fakeBr,
			BEADS_DB: database,
			BEADS_DIR: beads,
			BR_GATEPLANE_MARKER: marker,
			BR_GATEPLANE_SCRIPTS: scripts,
			BR_SHIM_PROJECT: project,
			OMP_KIT_FLEET_WATCH_CONFIG: fleetConfig,
			PYTHONPATH: scripts,
			XDG_STATE_HOME: state,
			TMPDIR: base,
			PATH: [fakebin, originalPath].filter(Boolean).join(delimiter),
		};
		const before = await runPythonBr(project, env, ["br", "update", "review-unticked", "--status", "in_review", "--db", database, "--actor", agent]);
		expect(before.rc).toBe(0);
		expect(readFileSync(marker, "utf8")).toContain("update review-unticked");

		const host = await createFlywheelHost(base, { env, home });
		await host.emit("session_start", { type: "session_start" }, host.ctx(project));
		const review = await runPythonBr(project, env, ["br", "update", "review-unticked", "--status", "in_review", "--db", database, "--actor", agent]);
		expect(review.rc, `${review.stderr}${review.stdout}`).toBe(4);
		expect(review.stderr).toContain("AC_UNTICKED_BUILD_LANDED");
		expect(env.PATH?.split(delimiter)[0]).toBe(bindir);

		const claim = await runPythonBr(project, env, ["br", "update", "claim-unreplayable", "--claim", "--db", database, "--actor", agent]);
		expect(claim.rc).toBe(4);
		expect(claim.stderr).toContain("REFUSED_NOT_REPLAYABLE");

		const create = await runPythonBr(project, env, ["br", "create", "Create fixture", "-t", "task", "-l", "gate", "-d", description, "--acceptance-criteria", unreplayable, "--db", database, "--actor", agent]);
		expect(create.rc).toBe(4);
		expect(create.stderr).toContain("r-verify-replayable");

		const cliEnv = Object.fromEntries(Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined));
		const doctor = await run([
			process.execPath, "run", "--no-env-file", "--config=/dev/null", join(kitRoot, "src/cli.ts"),
			"doctor", "--scope", "gates", "--json",
		], { cwd: kitRoot, deadline_s: fixtureDeadlineS(60), env: cliEnv });
		expect(doctor.rc).toBe(0);
		const body = JSON.parse(decode(doctor.stdout)) as {
			data: { findings: { component: string; status: string; reason: string; evidence?: Record<string, unknown> }[] };
		};
		const finding = body.data.findings.find((row) => row.component === "gates");
		expect(finding?.status).toBe("OK");
		expect(finding?.reason).toContain("GATEPLANE1 ok");
		expect(finding?.reason).toContain("AC_UNTICKED_BUILD_LANDED");
		expect(finding?.reason).toContain("REFUSED_NOT_REPLAYABLE");
		expect(finding?.reason).toContain("r-verify-replayable");
		const probeFixture = finding?.evidence?.fixture;
		expect(typeof probeFixture).toBe("string");
		if (typeof probeFixture === "string") {
			const tempRelative = relative(base, probeFixture);
			expect(tempRelative.startsWith("..")).toBe(false);
			expect(tempRelative).toContain("fixture-project");
			expect(probeFixture).not.toBe(project);
		}
		expect(finding?.evidence).toEqual(expect.objectContaining({
			live_tracker_mutated: false,
			probes: {
				in_review: { rc: 4, refused: true },
				claim: { rc: 4, refused: true },
				create: { rc: 4, refused: true },
				control: { rc: 0, admitted: true },
			},
		}));
		const equivalentDir = join(base, "release", "scripts");
		mkdirSync(equivalentDir, { recursive: true });
		const equivalentShim = join(equivalentDir, "br-shim.sh");
		writeFileSync(equivalentShim, readFileSync(join(scripts, "br-shim.sh")));
		const equivalentHome = join(base, "release-home");
		const equivalentBindir = join(equivalentHome, ".local", "share", "omp-kit", "agent-bin");
		mkdirSync(equivalentBindir, { recursive: true });
		symlinkSync(equivalentShim, join(equivalentBindir, "br"));
		expect(inspectAgentBrShimPath({ PATH: equivalentBindir }, equivalentHome, scripts)).toEqual({ ok: true, bindir: equivalentBindir });

		writeFileSync(equivalentShim, `${readFileSync(equivalentShim, "utf8")}\n# different shim\n`);
		const differentShim = inspectAgentBrShimPath({ PATH: equivalentBindir }, equivalentHome, scripts);
		expect(differentShim.ok).toBe(false);
		if (!differentShim.ok) expect(differentShim.reason).toContain("content differs from this release");
		const projectedEnv = { PATH: fakebin };
		expect(projectAgentBrShimPath(projectedEnv, equivalentHome, scripts).ok).toBe(false);
		expect(projectedEnv.PATH).toBe(fakebin);
		const differentPlane = await inspectGatePlane({
			root: kitRoot,
			home: equivalentHome,
			env: { ...env, HOME: equivalentHome, PATH: [equivalentBindir, fakebin, originalPath].join(delimiter) },
		});
		expect(differentPlane.status).toBe("FAIL");
		expect(differentPlane.reason).toContain("content differs from this release");
		expect(differentPlane.evidence?.probe).toBe("not-run");
	} finally {
		owned.cleanup();
	}
}, fixtureDeadlineS(120) * 1000); // The doctor child is bounded at fixtureDeadlineS(60); leave time to observe that result.

test.each(["source", "installed-release"] as const)("GATEPLANE1: %s gates scope never discovers unrelated OMP, while omp scope still probes its launcher", async (layout: SeatLayout) => {
	const owned = ownedTmp("gateplane-scope", { bead: "ompkit-774u.55" });
	try {
		const home = join(owned.path, "home");
		const bindir = join(home, ".local", "share", "omp-kit", "agent-bin");
		const external = join(owned.path, "external");
		const versionLog = join(external, "omp-version.log");
		mkdirSync(bindir, { recursive: true });
		mkdirSync(external, { recursive: true });
		symlinkSync(fixtureShim(owned.path, layout), join(bindir, "br"));
		writeFileSync(join(external, "omp"), '#!/bin/sh\nprintf \'%s\\n\' "$*" >> "${0%/*}/omp-version.log"\nprintf \'%s\\n\' \'not-a-version\'\n', { mode: 0o755 });
		const env = Object.fromEntries(Object.entries({
			...process.env, HOME: home, AGENT_NAME: "GateScope",
			XDG_DATA_HOME: join(home, ".local", "share"),
			XDG_STATE_HOME: join(home, ".local", "state"), TMPDIR: owned.path,
			PATH: [bindir, external, process.env.PATH ?? ""].join(delimiter),
		}).filter((entry): entry is [string, string] => entry[1] !== undefined));
		const doctorCommand = [
			process.execPath, "run", "--no-env-file", "--config=/dev/null", join(kitRoot, "src/cli.ts"), "doctor",
		];
		const gates = await run([...doctorCommand, "--scope", "gates", "--json"],
			{ cwd: kitRoot, deadline_s: fixtureDeadlineS(60), env });
		expect(gates.rc).toBe(0);
		const gateBody = JSON.parse(decode(gates.stdout)) as { data: { findings: { component: string; status: string }[] } };
		expect(gateBody.data.findings.find(row => row.component === "gates")?.status).toBe("OK");
		expect(existsSync(versionLog)).toBe(false);

		const omp = await run([...doctorCommand, "--scope", "omp", "--json"], { cwd: kitRoot, deadline_s: fixtureDeadlineS(60), env });
		expect(omp.rc).toBe(0);
		const ompBody = JSON.parse(decode(omp.stdout)) as { data: { findings: { component: string }[] } };
		expect(ompBody.data.findings.map(row => row.component)).toEqual(["omp"]);
		expect([...new Set(readFileSync(versionLog, "utf8").trim().split("\n"))]).toEqual(["--version"]);
	} finally {
		owned.cleanup();
	}
}, fixtureDeadlineS(180) * 1000);
