import { afterEach, beforeEach, expect, test } from "bun:test";
import { makeHarness } from "./harness.ts";

let saved: string | undefined;
beforeEach(() => {
	saved = process.env["OMP_KIT_ISOLATION"];
});
afterEach(() => {
	if (saved === undefined) delete process.env["OMP_KIT_ISOLATION"];
	else process.env["OMP_KIT_ISOLATION"] = saved;
});

test("no mode and no variable resolves to ovnfs, on the harness and in the driver env", async () => {
	delete process.env["OMP_KIT_ISOLATION"];
	const h = await makeHarness();
	expect(h.mode).toBe("ovnfs");
	expect(h.env["OMP_KIT_ISOLATION"]).toBe("ovnfs");
});

test("no mode reads OMP_KIT_ISOLATION, so a runner leg is followed with no code of the test's own", async () => {
	process.env["OMP_KIT_ISOLATION"] = "shared";
	const h = await makeHarness();
	expect(h.mode).toBe("shared");
	expect(h.env["OMP_KIT_ISOLATION"]).toBe("shared");
});

test("an explicit mode wins over the variable in both directions and overwrites the inherited env value", async () => {
	process.env["OMP_KIT_ISOLATION"] = "shared";
	const ovnfs = await makeHarness({ mode: "ovnfs" });
	expect(ovnfs.mode).toBe("ovnfs");
	expect(ovnfs.env["OMP_KIT_ISOLATION"]).toBe("ovnfs");
	process.env["OMP_KIT_ISOLATION"] = "ovnfs";
	const shared = await makeHarness({ mode: "shared" });
	expect(shared.mode).toBe("shared");
	expect(shared.env["OMP_KIT_ISOLATION"]).toBe("shared");
});

test("a value that is neither mode is refused instead of silently running the wrong leg", async () => {
	process.env["OMP_KIT_ISOLATION"] = "sharde";
	await expect(makeHarness()).rejects.toThrow(/sharde/);
	delete process.env["OMP_KIT_ISOLATION"];
	await expect(makeHarness({ mode: "bogus" as "ovnfs" })).rejects.toThrow(/bogus/);
});

test("the explicit mode reaches the driver run through the process env during a call", async () => {
	delete process.env["OMP_KIT_ISOLATION"];
	const h = await makeHarness({ mode: "shared" });
	expect(h.env["OMP_KIT_ISOLATION"]).toBe("shared");
	expect(process.env["OMP_KIT_ISOLATION"]).toBeUndefined();
});
