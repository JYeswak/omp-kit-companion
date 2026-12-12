// Affected-test source dependencies: src/ovnfs-checkouts.ts, src/land.ts, src/bead-pipeline.ts, src/checkout-reap.ts
import { expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import type * as Checkouts from "../../src/ovnfs-checkouts.ts";
import { runSync } from "../../src/kitlib/run.ts";
import { makeWorldRepo } from "./scratch-world.ts";

// The causal plant selects the exact parent's launcher, if present, at runtime.
const module = await import(process.env.OVNFS_CHECKOUTS_MODULE ?? "../../src/ovnfs-checkouts.ts") as typeof Checkouts;

// The recorder stands in for the native process; executing this fixture cannot mount or start anything.
test("OVNFSSINGLE1 refuses a foreign state before the checkout command reaches a served mount", () => {
	const world = makeWorldRepo("ovnfs-daemon-admission");
	try {
		const home = join(world.repo, "home");
		const state = join(home, ".local", "state", "ovnfs");
		const mount = join(home, "custom-mount");
		const bin = join(world.repo, "ovnfs-recorder");
		const effect = join(world.repo, "checkout-created");
		const status = join(world.repo, "status-probe");
		for (const dir of [state, mount, join(world.repo, "alternate")]) mkdirSync(dir, { recursive: true });
		writeFileSync(bin, `#!/bin/sh
case "$1" in
status) test "\${XDG_STATE_HOME:-}\${OVNFS_STATE:-}\${OVNFS_MOUNT:-}" = '' || exit 91
  printf '%s' clean > "$STATUS_PROBE"
  printf '%s' "$STATUS_JSON" ;;
new) printf '%s\\n%s\\n' "$OVNFS_STATE" "$OVNFS_MOUNT" > "$CHECKOUT_EFFECT" ;;
*) exit 92 ;;
esac
`, { mode: 0o700 });
		const env = { HOME: home, PATH: ["/bin", "/usr/bin"].join(delimiter), CHECKOUT_EFFECT: effect, STATUS_PROBE: status,
			STATUS_JSON: JSON.stringify({ version: 5, state, mount, socket: join(state, "admin.sock") }) };
		const checkout = (input: Record<string, string>) => {
			// The parent has no admission seam: exercising its original direct inherited environment must reach new.
			const selected = module.ovnfsLaunchEnvironment?.(world.repo, bin, input) ?? input;
			return runSync([bin, "new"], { cwd: world.repo, env: selected, deadline_s: 10 }).rc;
		};
		let refused = "";
		try { checkout({ ...env, XDG_STATE_HOME: join(world.repo, "alternate") }); }
		catch (error) { refused = error instanceof Error ? error.message : String(error); }
		expect({ marker: existsSync(effect), refusal: refused.split(":")[0] }).toEqual({ marker: false, refusal: "OVNFS_DAEMON_AMBIGUOUS" });
		expect(readFileSync(status, "utf8")).toBe("clean");
		expect(() => checkout({ ...env, OVNFS_MOUNT: join(home, "foreign") })).toThrow("OVNFS_DAEMON_AMBIGUOUS");
		expect(() => checkout({ ...env, OVNFS_STATE: state, STATUS_JSON: "{}" })).toThrow("OVNFS_DAEMON_AMBIGUOUS");
		expect(existsSync(effect)).toBe(false);
		expect(checkout({ ...env, OVNFS_STATE: state, OVNFS_MOUNT: mount })).toBe(0);
		expect(readFileSync(effect, "utf8")).toBe(`${state}\n${mount}\n`);
	} finally {
		world.remove();
	}
});
