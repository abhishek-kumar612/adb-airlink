import type { Endpoint } from "../endpoint.js";
import { AirlinkError, Exit } from "../errors.js";
import { succeeded } from "./executor.js";
import type { Adb, AdbOptions, AdbResult } from "./executor.js";

function pairingFailure(result: AdbResult): string {
  // Only report recognized reasons. ADB's raw pairing output can contain sensitive data.
  const output = result.stdout + "\n" + result.stderr;
  if (result.failure?.startsWith("Timed out") || /(?:timed out|10060)/i.test(output)) {
    return "The pairing attempt timed out.";
  }
  if (/wrong password or connection was dropped/i.test(output)) {
    return "ADB rejected the pairing code or the connection dropped.";
  }
  if (/connection refused|10061/i.test(output)) return "The phone refused the pairing connection.";
  if (/protocol fault/i.test(output)) return "ADB reported a pairing protocol error.";
  return "ADB did not confirm pairing.";
}

export async function pair(
  adb: Adb,
  endpoint: Endpoint,
  pairing: NonNullable<AdbOptions["pairing"]> = "interactive",
): Promise<void> {
  const result = await adb(["pair", endpoint.address], {
    pairing,
    timeoutMs: pairing === "interactive" ? 120_000 : 20_000,
  });
  // The native prompt has no newline when ADB's stdout is piped.
  const response = result.stdout.replace(/^Enter pairing code: */m, "");
  if (!succeeded(result) || !/^Successfully paired to \S+ \[guid=[^\s\]]+\]\r?$/m.test(response)) {
    const fallback = pairing === "interactive"
      ? "Otherwise, open a fresh pairing dialog and use its IP address, pairing port, and code."
      : "Otherwise, run adb-airlink qr and scan a fresh code.";
    throw new AirlinkError(
      `${pairingFailure(result)}\n` +
      "If your PC is already under Paired devices on the phone, run adb-airlink to connect.\n" +
      fallback,
      Exit.pairing,
    );
  }
}
