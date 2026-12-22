import { setTimeout as delay } from "node:timers/promises";
import { parseEndpoint } from "../endpoint.js";
import type { Endpoint } from "../endpoint.js";
import { AirlinkError, Exit } from "../errors.js";
import { succeeded } from "./executor.js";
import type { Adb } from "./executor.js";

export const connectService = "_adb-tls-connect._tcp";
export const pairingService = "_adb-tls-pairing._tcp";

export interface AddressTarget {
  endpoint: Endpoint;
  service?: string;
}

export type Target = AddressTarget | { service: string; serial: string };

export function targetLabel(target: Target): string {
  return "serial" in target ? target.serial : target.endpoint.address;
}

export function serviceInstance(name: string, type = connectService): string {
  const trimmed = name.replace(/\.$/, "");
  const lower = trimmed.toLowerCase();
  for (const suffix of [`.${type}.local`, `.${type}`]) {
    if (lower.endsWith(suffix)) return trimmed.slice(0, -suffix.length);
  }
  return trimmed;
}

export function parseServices(output: string, serviceType = connectService): AddressTarget[] {
  const targets: AddressTarget[] = [];
  const addresses = new Set<string>();
  const instances = new Set<string>();
  for (const line of output.split(/\r?\n/)) {
    const [name, type, address, extra] = line.trim().split(/\s+/);
    if (!name || !type || !address || extra || !/^[a-z\d][a-z\d._-]*$/i.test(name)) continue;
    if (type.replace(/\.$/, "").replace(/\.local$/i, "").toLowerCase() !== serviceType) continue;
    const endpoint = parseEndpoint(address, true);
    const service = serviceInstance(name, serviceType);
    if (!endpoint || addresses.has(endpoint.address) || instances.has(service.toLowerCase())) continue;
    addresses.add(endpoint.address);
    instances.add(service.toLowerCase());
    targets.push({ service, endpoint });
  }
  return targets;
}

export async function discover(
  adb: Adb, signal: AbortSignal, { attempts = 5, delayMs = 750, allowEmpty = false } = {},
): Promise<AddressTarget[]> {
  let available = false;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    signal.throwIfAborted();
    const result = await adb(["mdns", "services"], { timeoutMs: 3_000 });
    if (succeeded(result)) {
      available = true;
      const targets = parseServices(result.stdout);
      if (targets.length > 0) return targets;
    }
    if (attempt < attempts) await delay(delayMs, undefined, { signal });
  }
  if (allowEmpty) return [];
  const summary = available ? "No wireless devices discovered." : "ADB mDNS discovery is unavailable.";
  throw new AirlinkError(
    `${summary}\nEnable Wireless debugging, pair the device, and put both devices on the same Wi-Fi network.\n` +
    "If mDNS is blocked, use the IP address and port from the main Wireless debugging screen.\n" +
    "  adb-airlink <ip:port>",
    Exit.discovery,
  );
}
