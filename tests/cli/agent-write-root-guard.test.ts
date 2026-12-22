import { afterAll, expect, test } from "bun:test";
import { mkdirSync, realpathSync } from "node:fs";
import { join, sep } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import {
	checkWriteRoot, INTERNAL_ONLY_ALLOWLIST, REFUSAL_CODE, WriteRootRefusal, type VolumeProbe,
} from "../../src/kitlib/write-root.ts";

const fixture = ownedTmp("write-root-guard");
const root = realpathSync(fixture.path);
const internalRoot = join(root, "internal-volume");
const externalRoot = join(root, "external-volume");
const home = join(internalRoot, "home");
mkdirSync(home, { recursive: true });
mkdirSync(externalRoot, { recursive: true });
afterAll(() => fixture.cleanup());

function under(dir: string, path: string): boolean {
	return path === dir || path.startsWith(dir + sep);
}

// Simulated volumes: the internal volume hosts home, the external volume is the working volume
// agent write roots must land on. No mount name is hard-coded in shipped files.
function fakeProbe(): VolumeProbe {
	return {
		deviceOf(path) {
			if (under(externalRoot, path)) return 2n;
			if (under(internalRoot, path)) return 1n;
			throw new Error(`unclassified fixture path ${path}`);
		},
		volumeOf(path) {
			if (under(externalRoot, path)) return externalRoot;
			if (under(internalRoot, path)) return internalRoot;
			throw new Error(`unclassified fixture path ${path}`);
		},
	};
}

function scratchOn(dir: string, name: string): string {
	const path = join(dir, name);
	mkdirSync(path, { recursive: true });
	return path;
}

test("external-root-admitted: an agent write root on the external working volume is admitted", () => {
	const target = scratchOn(externalRoot, "agent-tmp");
	const admission = checkWriteRoot(target, { home, probe: fakeProbe() });
	expect(admission.admitted).toBe(true);
	expect(admission.basis).toBe("external-volume");
	expect(admission.resolvedVolume).toBe(externalRoot);
	expect(admission.expectedVolume).toBe(internalRoot);
	expect(admission.resolved).toBe(realpathSync(target));
});

test("internal-root-refused: an agent write root resolving to the internal volume is refused with a named code and the resolved volume", () => {
	const target = scratchOn(internalRoot, "agent-tmp");
	let caught: unknown;
	try {
		checkWriteRoot(target, { home, probe: fakeProbe(), override: null });
	} catch (error) {
		caught = error;
	}
	expect(caught).toBeInstanceOf(WriteRootRefusal);
	const refusal = caught as WriteRootRefusal;
	expect(refusal.code).toBe(REFUSAL_CODE);
	expect(refusal.code).toBe("WRITE_ROOT_INTERNAL_VOLUME");
	expect(refusal.path).toBe(target);
	expect(refusal.resolved).toBe(realpathSync(target));
	expect(refusal.resolvedVolume).toBe(internalRoot);
	expect(refusal.expectedVolume).toBe(internalRoot);
	expect(refusal.message).toContain(REFUSAL_CODE);
	expect(refusal.message).toContain(target);
	expect(refusal.message).toContain(`volume ${internalRoot}`);
	expect(refusal.message).toContain(`expected working volume ${internalRoot}`);
});

test("internal-allowlist-admitted: internal-only state is admitted with its written reason", () => {
	const target = join(home, ".local", "state", "omp-kit", "beads.db");
	mkdirSync(join(home, ".local", "state", "omp-kit"), { recursive: true });
	const admission = checkWriteRoot(target, { home, probe: fakeProbe(), override: null });
	expect(admission.basis).toBe("internal-allowlist");
	expect(admission.reason).toBe(INTERNAL_ONLY_ALLOWLIST.find(entry => entry.pattern.startsWith(".local/"))?.reason);
	expect(admission.reason?.length ?? 0).toBeGreaterThan(0);
	expect(admission.resolvedVolume).toBe(internalRoot);
});

test("operator-override-recorded: an override admits the internal root for the run and records its reason", () => {
	const target = scratchOn(internalRoot, "override-tmp");
	const admission = checkWriteRoot(target, {
		home, probe: fakeProbe(), override: "nightly gate needs the internal swap file",
	});
	expect(admission.basis).toBe("operator-override");
	expect(admission.reason).toBe("nightly gate needs the internal swap file");
	expect(admission.resolvedVolume).toBe(internalRoot);
});
