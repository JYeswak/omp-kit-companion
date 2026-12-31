"""One line in, one line out, through the real TypeScript gate via bun."""
import os
import sys

if sys.stdin.isatty():
    sys.exit("cases come on standard input; run `proof check`")
root = os.environ["PROOF_ROOT"]
sys.path.insert(0, os.path.join(root, "scripts"))
from pysafe import run_bounded  # noqa: E402

source = os.path.join(root, "src", "kit-auto-update-gate.ts")
lines = [line for line in sys.stdin.read().splitlines() if line]
script = r"""
const gate = await import(process.env.GATE_SOURCE);
const names = ["tagMatchesVersion", "versionNewer", "platformSupported", "tupleVerified",
  "attestationBundleRegular", "sameDirectory"];
const text = await Bun.stdin.text();
for (const line of text.split("\n").slice(0, -1)) {
  const facts = Object.fromEntries(names.map((name, i) => [name, line[i] === "1"]));
  const result = gate.autoUpdateAdmission(facts);
  console.log(result.allowed ? "ALLOW" : result.reason);
}
"""
env = {**os.environ, "GATE_SOURCE": source}
result = run_bounded(
    ["bun", "-e", script],
    30,
    input="".join(f"{line}\n" for line in lines).encode("utf-8"),
    cap_bytes=65536,
    env=env,
)
if result.returncode != 0:
    sys.stderr.buffer.write(result.stderr)
    sys.exit(result.returncode if result.returncode is not None else 1)
sys.stdout.buffer.write(result.stdout)
