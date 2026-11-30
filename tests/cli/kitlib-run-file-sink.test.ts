import { expect, test } from "bun:test";
import { readSync, readdirSync } from "node:fs";
import { runSyncToFile } from "../../src/kitlib/run-file-sink";
import { ownedTmpRoot } from "../../src/kitlib/tmp";
import { fixtureDeadlineS } from "./fixture-process";

test("the bounded synchronous stdout spool reads over 8 MiB, kills on deadline, and cleans up", () => {
	const present = () => readdirSync(ownedTmpRoot()).filter(name => name.startsWith(`run-sync-stdout.${process.pid}.`)).sort();
	const before = present();
	const size = 9 * 1024 * 1024;
	const options = { deadline_s: fixtureDeadlineS(), max_stdout_bytes: size + 512, max_output_bytes: 1024 };
	let scanned = 0;
	const result = runSyncToFile([process.execPath, "-e", `process.stdout.write(Buffer.alloc(${size}, 88))`], options, (fd, bytes) => {
		expect(bytes).toBe(size);
		const chunk = Buffer.alloc(65536);
		while (scanned < bytes) {
			const count = readSync(fd, chunk, 0, Math.min(chunk.length, bytes - scanned), scanned);
			if (count === 0) throw new Error("stdout spool ended early");
			expect(chunk[0]).toBe(88);
			expect(chunk[count - 1]).toBe(88);
			scanned += count;
		}
	});
	expect(result).toMatchObject({ rc: 0, truncated: false, timed_out: false });
	expect(scanned).toBe(size);
	expect(present()).toEqual(before);
	const limited = runSyncToFile([process.execPath, "-e", "process.stdout.write(Buffer.alloc(4096, 88))"],
		{ ...options, max_stdout_bytes: 512 }, () => { throw new Error("exhausted stdout cap"); });
	expect(limited).toMatchObject({ rc: null, truncated: true, timed_out: false });
	expect(present()).toEqual(before);
	// A real child must be alive past the deadline to exercise the kernel kill.
	const timed = runSyncToFile(["/bin/sleep", "300"],
		{ ...options, deadline_s: fixtureDeadlineS(0.2) }, () => { throw new Error("partial stdout"); });
	expect(timed).toMatchObject({ rc: null, killed: true, timed_out: true });
	expect(present()).toEqual(before);
}, fixtureDeadlineS(15) * 1000);

test("the file sink enforces its exact soft and hard kernel byte cap in the exec child", () => {
	const cap = 64 * 1024 * 1024;
	let observed: unknown;
	const result = runSyncToFile(["python3", "-c", "import json, resource; print(json.dumps(resource.getrlimit(resource.RLIMIT_FSIZE)))"],
		{ deadline_s: fixtureDeadlineS(), max_stdout_bytes: cap, max_output_bytes: 1024 }, (fd, size) => {
			const bytes = Buffer.alloc(size);
			expect(readSync(fd, bytes, 0, size, 0)).toBe(size);
			observed = JSON.parse(bytes.toString("utf8"));
		});
	expect(result).toMatchObject({ rc: 0, truncated: false, timed_out: false });
	expect(observed).toEqual([cap, cap]);
}, fixtureDeadlineS(10) * 1000);
