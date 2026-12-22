import { setTimeout as delay } from "node:timers/promises";
import { parseEndpoint } from "../endpoint.js";
import { AirlinkError, Exit } from "../errors.js";
import { connectService, discover, serviceInstance } from "./discovery.js";
import type { AddressTarget, Target } from "./discovery.js";
import { succeeded } from "./executor.js";
import type { Adb, AdbResult } from "./executor.js";

export interface Device {
  serial: string;
  status: string;
  model?: string;
  usb?: boolean;
}

export function parseDevices(output: string): Device[] {
  const lines = output.split(/\r?\n/);
  const header = lines.findIndex((line) => line.trim() === "List of devices attached");
  if (header === -1) return [];
  const devices: Device[] = [];
  for (const line of lines.slice(header + 1)) {
    const [serial, state, ...details] = line.trim().split(/\s+/);
    if (!serial || !/^[\x21-\x7e]+$/.test(serial) || !state) continue;
    const status = state === "no" && details[0] === "permissions" ? "no permissions" : state;
    if (!/^(device|offline|unauthorized|authorizing|bootloader|recovery|sideload|rescue|connecting|no permissions)$/.test(status)) continue;
    const model = details.find((detail) => detail.startsWith("model:"))?.slice(6).replace(/_/g, " ");
    const usb = details.some((detail) => detail.startsWith("usb:"));
    devices.push({ serial, status, model, usb });
  }
  return devices;
}

export async function listDevices(adb: Adb): Promise<Device[]> {
  const result = await adb(["devices", "-l"]);
  if (!succeeded(result) || !/^List of devices attached\s*$/m.test(result.stdout)) {
    throw new AirlinkError("Could not list devices through the ADB server. Check adb devices -l and retry.", Exit.adb);
  }
  return parseDevices(result.stdout);
}

function directMatch(target: AddressTarget, device: Device): boolean {
  return parseEndpoint(device.serial, true)?.address === target.endpoint.address;
}

function wirelessInstance(serial: string): string | undefined {
  const name = serial.toLowerCase().replace(/\.$/, "");
  if (!/^[a-z\d][a-z\d._-]*$/.test(name)) return;
  if (name.endsWith(`.${connectService}`) || name.endsWith(`.${connectService}.local`)) {
    return serviceInstance(serial);
  }
}

export function isWirelessTransport(device: Device): boolean {
  if (device.usb) return false;
  return wirelessInstance(device.serial) !== undefined || parseEndpoint(device.serial, true) !== undefined;
}

export function matchingDevice(target: Target, devices: Device[]): Device | undefined {
  if ("serial" in target) return devices.find((device) => device.serial === target.serial);
  const service = target.service?.toLowerCase();
  const matches = devices.filter((device) => {
    if (directMatch(target, device)) return true;
    return service !== undefined && wirelessInstance(device.serial)?.toLowerCase() === service;
  });
  return matches.find((device) => device.status === "device") ??
    matches.find((device) => device.status === "unauthorized") ??
    matches[0];
}

function onlineWirelessTargets(devices: Device[]): Target[] {
  const targets: Target[] = [];
  const services = new Set<string>();
  for (const { serial, status } of devices) {
    if (status !== "device") continue;
    const service = wirelessInstance(serial);
    if (!service || services.has(service.toLowerCase())) continue;
    services.add(service.toLowerCase());
    targets.push({ serial, service });
  }
  return targets;
}

export async function findWirelessTargets(adb: Adb, signal: AbortSignal): Promise<{
  targets: Target[];
  devices: Device[];
}> {
  let devices = await listDevices(adb);
  let online = onlineWirelessTargets(devices);
  let advertised: AddressTarget[];
  try {
    // One scan still exposes other choices when a wireless device is already online.
    advertised = await discover(adb, signal, online.length ? { attempts: 1, allowEmpty: true } : {});
  } catch (error) {
    if (!(error instanceof AirlinkError) || error.exitCode !== Exit.discovery) throw error;
    // ADB can establish an automatic connection while discovery is retrying.
    devices = await listDevices(adb);
    online = onlineWirelessTargets(devices);
    if (!online.length) throw error;
    advertised = [];
  }
  const advertisedServices = new Set(advertised.map((target) => target.service?.toLowerCase()));
  return {
    targets: [...advertised, ...online.filter((target) => !advertisedServices.has(target.service?.toLowerCase()))],
    devices,
  };
}

export async function startServer(adb: Adb): Promise<void> {
  const result = await adb(["start-server"], { timeoutMs: 12_000 });
  if (!succeeded(result)) {
    throw new AirlinkError("ADB server is unavailable. Try adb start-server and check that your SDK Platform-Tools are current.", Exit.adb);
  }
}

function connectionError(target: AddressTarget, device: Device | undefined, result: AdbResult): AirlinkError {
  const address = target.endpoint.address;
  let reason = "The selected device did not appear online";
  let advice = "Check the current connection port, Wi-Fi, and Wireless debugging, then retry.";
  const output = result.stderr + "\n" + result.stdout;
  if (device?.status === "unauthorized") {
    reason = "Device is unauthorized";
    advice = "Unlock the device, check Paired devices, and pair again if needed.";
  } else if (device?.status === "offline") {
    reason = "Device is offline";
  } else if (device) {
    reason = `Device reports ${device.status}`;
  } else if (/timed out|timeout|10060/i.test((result.failure ?? "") + output)) {
    reason = "Connection timed out";
  } else if (/refused|10061/i.test(output)) {
    reason = "Connection refused";
  } else if (/failed to authenticate|unauthorized/i.test(output)) {
    reason = "ADB authentication failed";
    advice = "Unlock the device, check Paired devices, and pair again if needed.";
  }
  return new AirlinkError(`${reason} at ${address}. ${advice}`, Exit.connection);
}

export async function connect(
  adb: Adb, target: Target, signal: AbortSignal, verifyDelayMs = 350,
): Promise<{ device: Device; reused: boolean }> {
  let devices = await listDevices(adb);
  const existing = matchingDevice(target, devices);
  if (existing?.status === "device") return { device: existing, reused: true };
  if ("serial" in target) {
    const state = existing ? `became ${existing.status}` : "disconnected";
    throw new AirlinkError(
      `The selected wireless device ${state}. Check Wireless debugging and retry, or use --address with the current connection port.`,
      Exit.connection,
    );
  }

  const address = target.endpoint.address;
  const connectToAddress = () => adb(["connect", address], { timeoutMs: 10_000 });
  let result = await connectToAddress();
  for (let attempt = 0; attempt < 4; attempt++) {
    devices = await listDevices(adb);
    const match = matchingDevice(target, devices);
    if (match?.status === "device") return { device: match, reused: false };
    if (match?.status === "unauthorized" || attempt === 3) throw connectionError(target, match, result);

    // Give a newly opened transport time to authenticate before resetting a stale one.
    const stale = devices.find((device) => device.status === "offline" && directMatch(target, device));
    if (attempt === 1 && stale) {
      const disconnected = await adb(["disconnect", stale.serial]);
      if (succeeded(disconnected)) result = await connectToAddress();
    }
    await delay(verifyDelayMs, undefined, { signal });
  }
  throw connectionError(target, matchingDevice(target, devices), result);
}
