#!/usr/bin/env node
// Judged synthetic two-host oracle for ompkit-kkjdg4 (REPRO1, B02 prep).
// Frozen original samples only: no network, no shells, no file arguments,
// no claim about independent real hosts or real external targets.
// Every verdict comes from ONE pure validator over actual input data.
// Usage: node hosts.mjs <case>   (literal case names below)
// Exit codes: 0 = validator PASS; 1 = named domain refusal/mismatch;
//             2 = usage error or inconclusive/unrun (not a result).

const RECIPE_ID = 'repro1/pinned-recipe/v1';
const EXACT_PATH = 'artifacts/out.html';

// Fictional receipt identities (synthetic fixtures, not real hosts).
const HOST_A = Object.freeze({
  host: 'fictional-host-a',
  workspace: 'fictional-host-a/ws-1',
  receiptId: 'a'.repeat(64),
});
const HOST_B = Object.freeze({
  host: 'fictional-host-b',
  workspace: 'fictional-host-b/ws-2',
  receiptId: 'b'.repeat(64),
});
const SAMPLE_BYTES = Buffer.from('alpha-host-bytes\n', 'utf8');

// ONE pure validator: decides from actual data, never from a case name.
export function validateTwoHosts({ hosts, bytes, recipeId, path }) {
  if (!hosts || hosts.length === 0)
    return { rc: 2, verdict: 'INCONCLUSIVE', reason: 'HOST_INCONCLUSIVE_UNRUN' };
  if (hosts.length === 1)
    return { rc: 2, verdict: 'INCONCLUSIVE', reason: 'HOST_INCONCLUSIVE_SINGLE_HOST' };
  if (hosts.length !== 2)
    return { rc: 2, verdict: 'INCONCLUSIVE', reason: 'HOST_INCONCLUSIVE_WRONG_HOST_COUNT' };
  if (recipeId !== RECIPE_ID)
    return { rc: 1, verdict: 'REFUSAL', reason: 'HOST_RECIPE_MISMATCH' };
  if (!path || path.length === 0)
    return { rc: 1, verdict: 'REFUSAL', reason: 'HOST_EMPTY_PATH' };
  const [a, b] = hosts;
  if (a.host === b.host || a.workspace === b.workspace || a.receiptId === b.receiptId)
    return { rc: 1, verdict: 'REFUSAL', reason: 'HOST_RECEIPT_NOT_INDEPENDENT' };
  if (!bytes || bytes.length !== 2)
    return { rc: 2, verdict: 'INCONCLUSIVE', reason: 'HOST_INCONCLUSIVE_MISSING_BYTES' };
  const [ba, bb] = bytes;
  if (ba.length !== bb.length || !ba.equals(bb)) {
    const n = Math.min(ba.length, bb.length);
    let offset = n;
    for (let i = 0; i < n; i++) if (ba[i] !== bb[i]) { offset = i; break; }
    return {
      rc: 1, verdict: 'REFUSAL', reason: 'HOST_VALUE_BYTE_DIFFERENCE',
      path, offset, byteA: ba[offset], byteB: bb[offset],
    };
  }
  return {
    rc: 0, verdict: 'PASS', hosts, recipeId, path,
    nonemptyPath: path.length > 0, distinctWorkspaces: a.workspace !== b.workspace,
    distinctReceipts: a.receiptId !== b.receiptId,
  };
}

const CASES = {
  // Positive: distinct host/workspace/receipt, same pinned recipe, equal bytes.
  'independent-two-hosts': () => validateTwoHosts({
    hosts: [HOST_A, HOST_B], bytes: [SAMPLE_BYTES, SAMPLE_BYTES], recipeId: RECIPE_ID, path: EXACT_PATH,
  }),
  // Mutation: replayed receipt — identical bytes, but same workspace + receipt.
  'replayed-same-workspace-receipt': () => validateTwoHosts({
    hosts: [HOST_A, { ...HOST_B, workspace: HOST_A.workspace, receiptId: HOST_A.receiptId }],
    bytes: [SAMPLE_BYTES, SAMPLE_BYTES], recipeId: RECIPE_ID, path: EXACT_PATH,
  }),
  // Mutation: equality broken at one byte (offset 11, 'b' -> 'X').
  'host-value-byte-difference': () => {
    const altered = Buffer.from(SAMPLE_BYTES);
    altered[11] = 0x58;
    return validateTwoHosts({
      hosts: [HOST_A, HOST_B], bytes: [SAMPLE_BYTES, altered], recipeId: RECIPE_ID, path: EXACT_PATH,
    });
  },
  // Mutation: same-host-only — single entry.
  'single-host': () => validateTwoHosts({
    hosts: [HOST_A], bytes: [SAMPLE_BYTES], recipeId: RECIPE_ID, path: EXACT_PATH,
  }),
  // Unrun: no hosts, no bytes.
  'unrun': () => validateTwoHosts({ hosts: [], bytes: [], recipeId: RECIPE_ID, path: EXACT_PATH }),
};

const argv = process.argv.slice(2);
if (argv.length !== 1) {
  console.log(JSON.stringify({
    verdict: 'INCONCLUSIVE', reason: argv.length === 0 ? 'MISSING_ARGUMENT' : 'TOO_MANY_ARGUMENTS',
    expected: Object.keys(CASES),
  }));
  process.exit(2);
}
if (argv[0] === '--list') {
  console.log(JSON.stringify({ cases: Object.keys(CASES) }));
  process.exit(0);
}
const run = CASES[argv[0]];
if (!run) {
  console.log(JSON.stringify({ verdict: 'INCONCLUSIVE', reason: 'UNKNOWN_CASE', expected: Object.keys(CASES) }));
  process.exit(2);
}
const result = run();
console.log(JSON.stringify({ case: argv[0], ...result }));
process.exit(result.rc);
