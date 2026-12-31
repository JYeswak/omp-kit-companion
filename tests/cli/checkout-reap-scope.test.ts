import { afterEach, expect, test } from "bun:test";
import { cleanupAllOwnedTmp } from "../../src/kitlib/tmp.ts";
import { reapFixture, removeFailureControl, runReap } from "./checkout-reap-service.helpers.ts";

afterEach(cleanupAllOwnedTmp);

test("reaper-scope control", () => {
	const fx = reapFixture(["scope-row"]);
	const receipt = runReap(fx, fx.names).result.receipt;
	expect(receipt).not.toBeNull();
	expect(receipt?.scan_scope.scope).toBe("checkouts");
	expect(receipt?.scan_scope.checkouts).toBe(1);
	expect(receipt?.candidates.length).toBeGreaterThan(0);
	expect(receipt?.scan_scope.deferred).toBe(receipt?.pending.length);
	expect(receipt?.scan_scope.deferred).not.toBe(receipt?.scan_scope.checkouts);
	expect(receipt?.removed).toEqual(["scope-row"]);
	expect(removeFailureControl()).toBe(true);
});
