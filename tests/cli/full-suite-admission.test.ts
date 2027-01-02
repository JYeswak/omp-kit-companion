import { expect, test } from "bun:test";
import { FORBIDDEN_FULL_SUITE_HARDWARE_IDS, localFullSuiteRefusal } from "../../src/full-suite-admission.ts";

test("FULLGATE1: local Mac hardware refuses full suite even when CI env is set", () => {
	const forbidden = [...FORBIDDEN_FULL_SUITE_HARDWARE_IDS][0]!;
	expect(localFullSuiteRefusal("darwin", forbidden)).toContain("LOCAL_FULL_SUITE_FORBIDDEN");
	expect(localFullSuiteRefusal("darwin", "HOSTED-MAC-RUNNER-ID")).toBeNull();
	expect(localFullSuiteRefusal("linux", null)).toBeNull();
});
