// Adapter from proof labels to the real fleet-guard checkout matcher.
const { checkoutCreationCommand } = await import(`${process.env.PROOF_ROOT}/src/fleet-guard/checkout-lifecycle.ts`);

const commands: Record<string, string> = {
	"inert-loop": `for c in a b; do "$c" --help | rg -i 'skill|foo|new'; done`,
	"inert-test": `for v in A B; do if [ -n "\${!v:-}" ]; then echo "$v=set"; fi; done`,
	"inert-board": `vb tasks create omp-kit 'ovnfs new --name x'`,
	"help": "ovnfs help new",
	"managed": "ovnfs new --name x",
	"managed-cd": "cd /repo && ovnfs new --name x",
	"managed-env": "env --chdir=/repo ovnfs new --name x",
	"multi": "ovnfs new --name first; ovnfs new --name second",
	"opaque": `node -e 'x("ovnfs","new","--name","x")'`,
	"dynamic": `cmd="ovnfs new --name x"; $cmd`,
	"unrecognized": "ovnfs --unrecognized new --name x",
};

for (const label of (await Bun.stdin.text()).split("\n").slice(0, -1)) {
	const command = commands[label];
	if (!command) throw new Error(`unknown proof case: ${label}`);
	const result = checkoutCreationCommand(command);
	const answer = result === undefined ? "not-applicable" : "refusal" in result ? "refused" : "managed";
	console.log(answer);
}
