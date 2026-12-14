import { expect, test } from "bun:test";
import { releaseStage } from "./release-local-fixture.ts";

// EXPORTINDEX1: the shared stage cutter feeds real shell to two suites, so a boundary that no longer exists must
// refuse loudly instead of returning an empty or backwards slice that executes as a silently truncated stage.
const PREFLIGHT = "# ---------------------------------------------------------------------------------------------- 1. preflight";

test("releaseStage returns the production slice between two real markers", () => {
	const slice = releaseStage("bounded() {", PREFLIGHT);
	expect(slice.startsWith("bounded() {")).toBe(true);
	expect(slice).toContain("kitlib_tmp");
	expect(slice.endsWith("\n")).toBe(true);
});

test("releaseStage refuses a start marker the script does not contain", () => {
	expect(() => releaseStage("no such start marker", PREFLIGHT)).toThrow(
		"release stage boundary missing: no such start marker / " + PREFLIGHT,
	);
});

test("releaseStage refuses an end marker the script does not contain after the start", () => {
	expect(() => releaseStage("bounded() {", "no such end marker")).toThrow(
		"release stage boundary missing: bounded() { / no such end marker",
	);
});

test("releaseStage refuses empty markers instead of slicing the whole script to nothing", () => {
	expect(() => releaseStage("", "")).toThrow("release stage boundary missing:  / ");
	expect(() => releaseStage("bounded() {", "")).toThrow("release stage boundary missing: bounded() { / ");
	expect(() => releaseStage("", PREFLIGHT)).toThrow("release stage boundary missing:  / " + PREFLIGHT);
});
