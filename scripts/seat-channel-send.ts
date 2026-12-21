// The Python create guard calls this entrypoint in source and in the release bundle.
import { loadFleetLiveset } from "../src/fleet-liveset.ts";
import { ternPaneId } from "../src/plane-tern.ts";
import { findSeatRecordForPane, gateSeatChannelSend, NO_SEAT, seatChannelStateDir, sendSeatChannelMessage } from "../src/seat-channel.ts";

function refuse(code: string, detail: string): number {
	console.log(JSON.stringify({ status: "REFUSED", code, detail }));
	return 1;
}

async function main(address: string): Promise<number> {
	if (!address.startsWith("tern:") || ternPaneId(address) === null) {
		return refuse(NO_SEAT, `invalid director address ${address}; expected tern:<decimal block id>`);
	}
	const stateDir = seatChannelStateDir(process.env);
	const seat = findSeatRecordForPane(stateDir, address, { cwd: process.cwd() });
	if (seat.status === "MISSING") {
		return refuse(NO_SEAT, `no fresh director seat for ${address} (${seat.reason})`);
	}
	const hold = gateSeatChannelSend(loadFleetLiveset(), seat, address);
	if (hold) return refuse(hold.code, hold.detail);

	const { status, code, detail, receiptPath } = await sendSeatChannelMessage({
		stateDir, record: seat.record, content: await Bun.stdin.text(),
		pollMs: 100, deadlineMs: 15_000, wait: Bun.sleep, now: Date.now,
	});
	console.log(JSON.stringify({ status, code, detail, receiptPath }));
	return status === "DELIVERED" ? 0 : 1;
}

process.exitCode = await main(process.argv[2] ?? "");
