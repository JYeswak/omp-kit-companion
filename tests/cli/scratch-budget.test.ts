// WRITERBUDGET1 (ompkit-9kunz): the creation cap reserved nominal bytes and never looked at what a reservation
// actually occupied, so a dir could grow past its budget with nothing refusing. These cases pin the write-side
// reader: actual bytes in 512-byte blocks, hard links counted once, an unmeasurable tree UNKNOWN (never zero),
// and the CLI verb that answers a writer's admission.
import { afterEach, expect, test } from "bun:test";
import { linkSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ownedTmp, type OwnedTmp } from "../../src/kitlib/tmp.ts";
import { run } from "../../src/kitlib/run.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { apfsContainerUuidForDevice, auditScratchBudgets, parsePlistXml, pathBytesConsumed, sharedPoolFor } from "../../src/scratch.ts";

const owned: OwnedTmp[] = [];
afterEach(() => {
	for (const tmp of owned.splice(0)) tmp.cleanup();
});

/** The CLI under test, spawned through kitlib run (the repo's one spawn path). */
async function admit(w: { state: string; tmp: { path: string } }, dir: string, bytes: number, quote: string) {
	const env = Object.fromEntries(Object.entries({ ...process.env, XDG_STATE_HOME: w.state, HOME: w.tmp.path,
		OMP_KIT_SCRATCH_POOL_QUOTE: quote }).filter((entry): entry is [string, string] => entry[1] !== undefined));
	const result = await run([process.execPath, join(import.meta.dir, "../../src/cli.ts"),
		"scratch", "budget", "--dir", dir, "--bytes", String(bytes), "--json"], { deadline_s: fixtureDeadlineS(180), max_output_bytes: 1 << 20, env });
	return { code: result.rc, out: new TextDecoder().decode(result.stdout) + new TextDecoder().decode(result.stderr) };
}

function world() {
	const tmp = ownedTmp("scratch-budget");
	owned.push(tmp);
	const state = join(tmp.path, "state");
	mkdirSync(join(state, "omp-kit"), { recursive: true, mode: 0o700 });
	const dir = join(tmp.path, "var", "agent-tmp", `work.${process.pid}`);
	mkdirSync(dir, { recursive: true });
	const ledger = join(state, "omp-kit", "scratch-budgets.json");
	const write = (dirPath: string, budget: number, released = false) => writeFileSync(ledger,
		JSON.stringify({ version: 1, dirs: { [dirPath]: { budget, agent: "BudgetSeat", bead: "ompkit-9kunz", released } } }));
	const writeMany = (entries: Record<string, number>) => writeFileSync(ledger, JSON.stringify({ version: 1,
		dirs: Object.fromEntries(Object.entries(entries).map(([path, budget]) => [path, { budget, agent: "BudgetSeat", bead: "ompkit-9kunz", released: false }])) }));
	return { tmp, state, dir, ledger, write, writeMany };
}

test("WRITERBUDGET1 actual bytes decide, not the nominal reservation", () => {
	const w = world();
	// One 8192-byte file allocates 16 blocks of 512; the dir itself allocates at least one block.
	writeFileSync(join(w.dir, "payload"), Buffer.alloc(8192, 1));
	const consumed = pathBytesConsumed(w.dir);
	expect(consumed).not.toBeNull();
	expect(consumed!).toBeGreaterThanOrEqual(8192);
	// Under budget: not over.
	w.write(w.dir, consumed! + 1_000_000);
	expect(auditScratchBudgets(w.ledger, { dir: w.dir })[0]).toMatchObject({ over: false, consumed, reason: null });
	// A budget below what the tree already occupies is OVER, whatever the reservation said.
	w.write(w.dir, 1024);
	expect(auditScratchBudgets(w.ledger, { dir: w.dir })[0]).toMatchObject({ over: true, budget: 1024, consumed, reason: null });
});

test("WRITERBUDGET1 a hard link is counted once, and a released reservation is not reported", () => {
	const w = world();
	writeFileSync(join(w.dir, "one"), Buffer.alloc(8192, 2));
	const one = pathBytesConsumed(w.dir)!;
	linkSync(join(w.dir, "one"), join(w.dir, "two"));
	// Same inode under a second name: the dir's own blocks are unchanged and the file is not counted twice.
	expect(pathBytesConsumed(w.dir)).toBe(one);
	w.write(w.dir, 1_000_000, true);
	expect(auditScratchBudgets(w.ledger, { dir: w.dir })).toEqual([]);
});

test("WRITERBUDGET1 an unmeasurable tree is UNKNOWN, never zero, and an invalid ledger is no reservation", () => {
	const w = world();
	writeFileSync(join(w.dir, "payload"), Buffer.alloc(4096, 3));
	// A valid reservation whose dir does not exist cannot be measured: UNKNOWN with a null ratio, never 0 and
	// never under budget.
	const absent = join(w.tmp.path, "var", "agent-tmp", "absent");
	w.write(absent, 1_000_000);
	expect(pathBytesConsumed(absent)).toBeNull();
	expect(auditScratchBudgets(w.ledger, { dir: absent })[0]).toMatchObject({ consumed: null, ratio: null, over: false, reason: "consumed-unknown" });
	// The ledger reader rejects a non-positive budget, so that file is no reservation at all. The caller must
	// refuse the write on an empty answer; it is not an empty allowance.
	w.write(w.dir, 0);
	expect(auditScratchBudgets(w.ledger, { dir: w.dir })).toEqual([]);
	expect(auditScratchBudgets(join(w.tmp.path, "no-ledger.json"))).toEqual([]);
});

test("WRITERBUDGET1 the CLI verb refuses an over-budget write and admits an under-budget one", async () => {
	const w = world();
	writeFileSync(join(w.dir, "payload"), Buffer.alloc(8192, 4));
	const consumed = pathBytesConsumed(w.dir)!;
	const roomy = JSON.stringify({ key: "pool-roomy", freeBytes: 10_000_000_000, floorBytes: 1_000_000_000 });
	const withBudget = async (budget: number, bytes: number) => {
		w.write(w.dir, budget);
		return admit(w, w.dir, bytes, roomy);
	};
	// Control: room for the write.
	const admitted = await withBudget(consumed + 4096, 4096);
	expect(admitted.code).toBe(0);
	expect(JSON.parse(admitted.out).data).toMatchObject({ admitted: true, writer: "BudgetSeat", budgetBytes: consumed + 4096 });
	// Planted: one byte past the budget is refused, naming the writer and the budget.
	const refused = await withBudget(consumed + 4096, 4097);
	expect(refused.code).toBe(2);
	expect(refused.out).toContain("SCRATCH_WRITE_BUDGET_EXCEEDED");
	expect(refused.out).toContain(`writer BudgetSeat would exceed its ${consumed + 4096}-byte budget`);
	// An unknown reservation is refused, not admitted blind: no ledger entry names this dir, so there is no
	// budget to admit against.
	w.write(join(w.tmp.path, "elsewhere"), 1024);
	const unknown = await admit(w, w.dir, 1, roomy);
	expect(unknown.code).toBe(2);
	expect(unknown.out).toContain("SCRATCH_BUDGET_UNKNOWN_RESERVATION");
}, fixtureDeadlineS(60) * 1000);

const APFS_FIXTURE = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>Containers</key><array>
<dict><key>APFSContainerUUID</key><string>UUID-DISK3</string><key>Volumes</key><array>
<dict><key>DeviceIdentifier</key><string>disk3s1</string></dict>
<dict><key>DeviceIdentifier</key><string>disk3s5</string></dict>
<dict><key>DeviceIdentifier</key><string>disk3s6</string></dict>
</array></dict>
<dict><key>APFSContainerUUID</key><string>UUID-DISK8</string><key>Volumes</key><array>
<dict><key>DeviceIdentifier</key><string>disk8s2</string></dict>
</array></dict>
</array></dict></plist>`;

// The live Studio shape (diskutil apfs list -plist, 2026-12-28): ZestWork disk7s1 carries an empty Roles
// <array/> and <false/>/<true/> flags, after a container whose volume also has <array/>. Before the
// self-closing fix the reader read past each <array/>, failed, and every pool on the host was UNKNOWN.
const APFS_EMPTY_ELEMENTS_FIXTURE = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict><key>Containers</key><array>
<dict><key>APFSContainerUUID</key><string>UUID-DISK3</string><key>Volumes</key><array>
<dict><key>DeviceIdentifier</key><string>disk3s5</string><key>Roles</key><array><string>Data</string></array></dict>
<dict><key>DeviceIdentifier</key><string>disk3s6</string><key>Roles</key><array/><key>Name</key><string/></dict>
</array></dict>
<dict><key>APFSContainerUUID</key><string>UUID-DISK7</string><key>PhysicalStores</key><array>
<dict><key>DeviceIdentifier</key><string>disk6s2</string></dict></array><key>Extra</key><dict/><key>Volumes</key><array>
<dict><key>CryptoMigrationOn</key><false/><key>DeviceIdentifier</key><string>disk7s1</string><key>Encryption</key><true/>
<key>Name</key><string>ZestWork</string><key>Roles</key><array/></dict>
</array></dict>
</array></dict></plist>`;

test("WRITERBUDGET1 empty <array/>, <dict/> and <string/> parse as empty values; the real target resolves and a missing one does not", () => {
	expect(apfsContainerUuidForDevice(APFS_EMPTY_ELEMENTS_FIXTURE, "disk7s1")).toBe("UUID-DISK7");
	expect(apfsContainerUuidForDevice(APFS_EMPTY_ELEMENTS_FIXTURE, "disk3s6")).toBe("UUID-DISK3");
	expect(apfsContainerUuidForDevice(APFS_EMPTY_ELEMENTS_FIXTURE, "disk7s9")).toBeNull();
	expect(apfsContainerUuidForDevice(APFS_EMPTY_ELEMENTS_FIXTURE, "disk17s1")).toBeNull();
	expect(parsePlistXml("<plist><dict><key>a</key><array/><key>b</key><dict/><key>c</key><string/></dict></plist>"))
		.toEqual({ a: [], b: {}, c: "" });
	// A self-closing element that must have a body is still refused, not read as zero.
	expect(() => parsePlistXml("<plist><dict><key>n</key><integer/></dict></plist>")).toThrow("plist:empty-integer");
});

test("WRITERBUDGET1 siblings join one APFS container UUID; a distinct container and a snapshot stay correct", () => {
	// The exact host shape: Data disk3s5 and VM disk3s6 are one pool; ZestData disk8s2 is another.
	expect(apfsContainerUuidForDevice(APFS_FIXTURE, "disk3s5")).toBe("UUID-DISK3");
	expect(apfsContainerUuidForDevice(APFS_FIXTURE, "disk3s6")).toBe("UUID-DISK3");
	expect(apfsContainerUuidForDevice(APFS_FIXTURE, "disk8s2")).toBe("UUID-DISK8");
	// An APFS snapshot reports its parent device (disk3s1s1 belongs to disk3s1); the boundary keeps
	// disk1s1 from swallowing disk1s10.
	expect(apfsContainerUuidForDevice(APFS_FIXTURE, "disk3s1s1")).toBe("UUID-DISK3");
	expect(apfsContainerUuidForDevice(APFS_FIXTURE, "disk1s10")).toBeNull();
	if (process.platform === "darwin") {
		const fakeRun = ((argv: readonly string[]) => {
			const text = argv[0] === "df" ? "/dev/disk3s5 1000 500 500 50% /\n" : APFS_FIXTURE;
			return { rc: 0, timed_out: false, killed: false, stdout: new TextEncoder().encode(text), stderr: new Uint8Array(), truncated: false,
				elapsed_s: 0, total_truncated: false } as never;
		}) as never;
		expect(sharedPoolFor("/Users/josh/Developer", fakeRun)).toMatchObject({ key: "UUID-DISK3", source: "apfs-container-uuid" });
	}
});

test("WRITERBUDGET1 two siblings on one pool contend for one allowance; another container and a small writer proceed", async () => {
	const w = world();
	const sibling = join(w.tmp.path, "var", "agent-tmp", `sibling.${process.pid}`);
	mkdirSync(sibling, { recursive: true });
	w.writeMany({ [w.dir]: 100_000_000, [sibling]: 100_000_000 });
	const quote = JSON.stringify({ key: "POOL-ONE", freeBytes: 10_000_000_000, floorBytes: 9_990_000_000 }); // 10 MB of headroom
	const first = await admit(w, w.dir, 6_000_000, quote);
	expect(first.code).toBe(0);
	// The sibling writes into a different dir with its own budget, yet the pool has only 4 MB left: it contends.
	const second = await admit(w, sibling, 6_000_000, quote);
	expect(second.code).toBe(2);
	expect(second.out).toContain("SCRATCH_POOL_BUDGET_EXCEEDED");
	expect(second.out).toContain("POOL-ONE");
	// A small eligible writer on the same pool still proceeds.
	const small = await admit(w, sibling, 1_000_000, quote);
	expect(small.code).toBe(0);
	// A different container has its own headroom and is not blocked by this pool's grants.
	const other = await admit(w, sibling, 5_000_000, JSON.stringify({ key: "POOL-TWO", freeBytes: 6_000_000, floorBytes: 1_000_000 }));
	expect(other.code).toBe(0);
}, fixtureDeadlineS(60) * 1000);

test("WRITERBUDGET1 concurrent admissions serialize on the grant lock: only one spends the headroom", async () => {
	const w = world();
	w.write(w.dir, 100_000_000);
	const quote = JSON.stringify({ key: "POOL-RACE", freeBytes: 10_000_000_000, floorBytes: 9_990_000_000 });
	const results = await Promise.all([admit(w, w.dir, 6_000_000, quote), admit(w, w.dir, 6_000_000, quote)]);
	expect(results.map(result => result.code).sort()).toEqual([0, 2]);
	expect(results.find(result => result.code === 2)!.out).toContain("SCRATCH_POOL_BUDGET_EXCEEDED");
}, fixtureDeadlineS(60) * 1000);
