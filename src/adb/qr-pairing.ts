import { randomBytes } from "node:crypto";
import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import type { Endpoint } from "../endpoint.js";
import { AirlinkError, Exit } from "../errors.js";
import { pairingService, parseServices } from "./discovery.js";
import { succeeded } from "./executor.js";
import type { Adb } from "./executor.js";
import { pair } from "./pairing.js";

export async function pairWithQr(
  adb: Adb,
  signal: AbortSignal,
  showQr: (payload: string) => void,
  { scanTimeoutMs = 90_000, pollIntervalMs = 750 } = {},
): Promise<Endpoint> {
  signal.throwIfAborted();
  const service = `studio-${randomBytes(5).toString("hex")}`;
  const code = randomBytes(7).toString("base64url");
  showQr(`WIFI:T:ADB;S:${service};P:${code};;`);
  const deadline = performance.now() + scanTimeoutMs;
  let discoveryWorked = false;
  while (performance.now() < deadline) {
    signal.throwIfAborted();
    const remaining = Math.ceil(deadline - performance.now());
    if (remaining < 1) break;
    const result = await adb(["mdns", "services"], { timeoutMs: Math.min(3_000, remaining) });
    if (succeeded(result)) {
      discoveryWorked = true;
      const match = parseServices(result.stdout, pairingService)
        .find((entry) => entry.service?.toLowerCase() === service);
      if (match) {
        await pair(adb, match.endpoint, { code });
        return match.endpoint;
      }
    }
    const pause = Math.min(pollIntervalMs, deadline - performance.now());
    if (pause > 0) await delay(pause, undefined, { signal });
  }
  signal.throwIfAborted();
  const reason = discoveryWorked ? "No matching QR pairing request was discovered." : "ADB mDNS discovery did not respond.";
  throw new AirlinkError(
    `${reason} Keep both devices on the same Wi-Fi network and retry.\n` +
    "If mDNS is unavailable, choose Pair device with pairing code and run adb-airlink pair <ip:port>.",
    Exit.pairing,
  );
}
