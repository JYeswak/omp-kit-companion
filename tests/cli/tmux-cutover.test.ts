import { expect, test } from "bun:test";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixtureAsync } from "./fixture-process.ts";
import { seatSendFixture } from "./seat-send-fixture.ts";

const repoRoot = resolve(import.meta.dir, "../..");

for (const pane of ["%5", "1", "fleet:1"]) {
	test(`planted: ${pane} is refused even when a kit-seat record exists`, async () => {
		const scratch = ownedTmp("tmux-cutover");
		try {
			const fixture = await seatSendFixture({ scratch: scratch.path, pane: "5" });
			const result = await fixture.prove({ session: "fleet", pane });

			expect(result).toMatchObject({ status: "ADMISSION_REFUSED", code: "TMUX_SEND_DISABLED", sends: 0, drop_path: null });
			expect(fixture.h.inboxFiles()).toEqual([]);
			expect(fixture.h.sent).toEqual([]);
			expect(readdirSync(fixture.dropDir)).toEqual([]);
		} finally {
			scratch.cleanup();
		}
	}, fixtureDeadlineS() * 1000);
}

test("CLI reports the named refusal without executing tmux or ntm", async () => {
	const scratch = ownedTmp("tmux-cli-cutover");
	try {
		const log = join(scratch.path, "terminal-calls");
		for (const name of ["tmux", "ntm"]) {
			writeFileSync(join(scratch.path, name), '#!/bin/sh\nprintf "%s\\n" "$*" >> "$TERMINAL_CALLS"\nexit 1\n', { mode: 0o755 });
		}
		const result = await runFixtureAsync([process.execPath, "run", "--no-env-file", "--config=/dev/null",
			"src/cli.ts", "send", "fleet", "%5", "cutover fixture", "--json"], {
			cwd: repoRoot,
			env: { ...process.env, HOME: scratch.path, XDG_STATE_HOME: join(scratch.path, "state"), TMUX: undefined,
				TMUX_TMPDIR: scratch.path, TERMINAL_CALLS: log, PATH: `${scratch.path}:${process.env.PATH ?? ""}` },
		});
		expect(result.rc).toBe(2);
		expect(JSON.parse(new TextDecoder().decode(result.stdout)).errors).toMatchObject([{ code: "TMUX_SEND_DISABLED" }]);
		expect(existsSync(log)).toBe(false);
	} finally {
		scratch.cleanup();
	}
}, fixtureDeadlineS() * 1000);

test("a native address still delivers through the kit-seat channel", async () => {
	const scratch = ownedTmp("native-send-control");
	try {
		const fixture = await seatSendFixture({ scratch: scratch.path, pane: "5" });
		const result = await fixture.prove({ message: "native control message" });

		expect(result).toMatchObject({ status: "OK", sends: 1, drop_path: null });
		expect(fixture.h.sent).toHaveLength(1);
		expect(fixture.h.sent[0]?.content).toContain("native control message");
	} finally {
		scratch.cleanup();
	}
}, fixtureDeadlineS() * 1000);
