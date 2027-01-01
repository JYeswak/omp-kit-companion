#!/usr/bin/env bun
// AFFECTEDROOT1: the implementation lives in src/affected-tests.ts so src/stale-test.ts imports code, not a script.
import { runAffectedTests } from "../src/affected-tests.ts";
export * from "../src/affected-tests.ts";
if (import.meta.main) runAffectedTests(process.argv.slice(2)).then((code) => process.exit(code));
