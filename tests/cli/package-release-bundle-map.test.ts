import { describe, expect, test } from "bun:test";
import { BUNDLE_ERRORS } from "../../scripts/package-release.ts";

// The packaging contract, asserted from the exported map instead of the source text:
// every extension that imports src/ must be bundled or the load gate ships a raw
// file whose `../src/*.ts` import cannot resolve in the installed package.
describe("package release bundle map", () => {
	test("kit-seat is bundled so the load gate resolves src", () => {
		expect(BUNDLE_ERRORS["extensions/kit-seat.ts"]).toBe("KIT_SEAT_BUNDLE_FAILED");
	});
	test("ee ambient extension is bundled with its local helper modules", () => {
		expect(BUNDLE_ERRORS["extensions/ee-ambient-session-start.ts"]).toBe("EE_AMBIENT_BUNDLE_FAILED");
	});
	test("unrelated extensions keep their existing bundle contract", () => {
		expect(BUNDLE_ERRORS["extensions/kit-seat.ts"]).toBe("KIT_SEAT_BUNDLE_FAILED");
		expect(BUNDLE_ERRORS["extensions/nonexistent-extension.ts"]).toBeUndefined();
		expect(BUNDLE_ERRORS["extensions/kit-save-guard.ts"]).toBe("SAVE_GUARD_BUNDLE_FAILED");
	});
});
