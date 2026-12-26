import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { release as osRelease } from "node:os";
import { dirname, join } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";

// The hosted signer (scripts/sign-qualified-darwin.sh) failed in release run 51892477611 with
// "error: The specified item could not be found in the keychain." codesign found the identity in the
// temporary keychain but its private key was not on the user search list. This Mac-tier test makes
// no Apple secret: it creates a self-signed code-signing identity on the runner and proves the plant
// (codesign without the keychain on the list is red) before proving the fix (on the list it signs
// and verifies, and the previous list comes back).
const isMac = process.platform === "darwin";
// macOS 15 (Darwin 24) is the hosted macos-15 runner where the signer failed; newer macOS reads the
// private key from the --keychain directly and signs even without the search-list entry (measured on
// Darwin 26: rc 0). The plant is asserted where the failure occurs.
const darwinMajor = Number(osRelease().split(".")[0]);
const decoder = new TextDecoder();

describe.skipIf(!isMac)("hosted signer: codesign needs the temporary keychain on the user search list", () => {
  const tmp = ownedTmp("signer-keychain-search-list");
  let work = "";
  let keychain = "";
  let identity = "";
  let original: string[] = [];

  function run(file: string, args: string[]) {
    const result = runFixture([file, ...args], { cwd: work, floor_s: 30, label: "signer-keychain-search-list" });
    return { rc: result.rc, out: `${decoder.decode(result.stdout)}${decoder.decode(result.stderr)}` };
  }

  function readList(): string[] {
    return run("security", ["list-keychains", "-d", "user"]).out
      .split("\n")
      .map((line) => line.trim().replace(/^"|"$/g, ""))
      .filter((line) => line.length > 0);
  }

  beforeAll(() => {
    work = tmp.path;
    writeFileSync(join(work, "req.cnf"), [
      "[req]",
      "distinguished_name=dn",
      "x509_extensions=ext",
      "prompt=no",
      "[dn]",
      "CN=Probe Code Signing",
      "[ext]",
      "keyUsage=digitalSignature",
      "extendedKeyUsage=codeSigning",
      "basicConstraints=CA:FALSE",
      "",
    ].join("\n"));
    expect(run("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", join(work, "key.pem"),
      "-out", join(work, "cert.pem"), "-days", "1", "-config", join(work, "req.cnf")]).rc).toBe(0);
    expect(run("openssl", ["pkcs12", "-export", "-inkey", join(work, "key.pem"), "-in", join(work, "cert.pem"),
      "-out", join(work, "id.p12"), "-passout", "pass:probe"]).rc).toBe(0);
    keychain = join(work, "signing.keychain-db");
    const password = "probe-keychain-password";
    for (const args of [
      ["create-keychain", "-p", password, keychain],
      ["unlock-keychain", "-p", password, keychain],
      ["import", join(work, "id.p12"), "-k", keychain, "-P", "probe", "-T", "/usr/bin/codesign"],
      ["set-key-partition-list", "-S", "apple-tool:,apple:", "-s", "-k", password, keychain],
    ]) expect(run("security", args).rc, args[0]).toBe(0);
    const found = run("security", ["find-identity", "-p", "codesigning", keychain]);
    identity = found.out.split("\n").map((line) => line.match(/([0-9A-F]{40})/)?.[1]).find((value) => value) ?? "";
    expect(identity).not.toBe("");
    original = readList();
    copyFileSync("/usr/bin/true", join(work, "true-copy"));
  });

  afterAll(() => {
    if (original.length > 0) run("security", ["list-keychains", "-d", "user", "-s", ...original]);
    if (keychain) run("security", ["delete-keychain", keychain]);
    tmp.cleanup();
  });

  test("without the keychain on the list codesign fails with the hosted signer's message (plant)", () => {
    const result = run("codesign", ["--force", "--keychain", keychain, "--sign", identity, join(work, "true-copy")]);
    if (darwinMajor <= 24) {
      expect(result.rc).not.toBe(0);
      expect(result.out).toContain("The specified item could not be found in the keychain.");
    } else {
      expect(result.rc, `Darwin ${osRelease()} reads the keychain directly`).toBe(0);
    }
  });

  test("with the keychain on the list codesign signs and verifies, paths with spaces stay, the list returns", () => {
    run("security", ["list-keychains", "-d", "user", "-s", keychain, ...original]);
    try {
      const signed = run("codesign", ["--force", "--keychain", keychain, "--sign", identity, join(work, "true-copy")]);
      expect(signed.rc, signed.out).toBe(0);
      const verified = run("codesign", ["--verify", "--strict", join(work, "true-copy")]);
      expect(verified.rc, verified.out).toBe(0);

      // the script saves the quoted list and restores it: a path with spaces must survive both ways
      const spaced = join(work, "dir with space", "probe keychain.keychain-db");
      mkdirSync(dirname(spaced), { recursive: true });
      expect(run("security", ["create-keychain", "-p", "spaced-password", spaced]).rc).toBe(0);
      try {
        run("security", ["list-keychains", "-d", "user", "-s", spaced, ...original]);
        expect(readList()).toContain(spaced);
        run("security", ["list-keychains", "-d", "user", "-s", ...original]);
        expect(readList()).toEqual(original);
      } finally {
        run("security", ["delete-keychain", spaced]);
      }
    } finally {
      run("security", ["list-keychains", "-d", "user", "-s", ...original]);
    }
  });
}, fixtureDeadlineS(120) * 1000);
