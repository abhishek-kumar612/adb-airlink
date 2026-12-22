import { setTimeout as delay } from "node:timers/promises";
import { AirlinkError, Exit } from "../errors.js";
import { isWirelessTransport, listDevices } from "./connection.js";
import type { Device } from "./connection.js";
import type { Adb } from "./executor.js";

export async function disconnectWireless(
  adb: Adb,
  signal: AbortSignal,
  select: (devices: Device[]) => Promise<Device>,
  verifyDelayMs = 250,
): Promise<Device | undefined> {
  const wireless = (await listDevices(adb)).filter(isWirelessTransport);
  if (!wireless.length) return;
  const selected = wireless.length === 1 ? wireless[0]! : await select(wireless);
  signal.throwIfAborted();
  const stillPresent = (device: Device) => device.serial === selected.serial && isWirelessTransport(device);
  if (wireless.length > 1 && !(await listDevices(adb)).some(stillPresent)) return selected;
  await adb(["disconnect", selected.serial]);

  // ADB can report success before removing the transport, or fail after it disappears.
  for (let attempt = 0; attempt < 4; attempt++) {
    if (attempt > 0) await delay(verifyDelayMs, undefined, { signal });
    const devices = await listDevices(adb);
    if (!devices.some(stillPresent)) return selected;
  }
  throw new AirlinkError(
    "The selected wireless device is still listed by ADB. It may have reconnected automatically. " +
    "Turn off Wireless debugging on the device if you need it to stay disconnected.",
    Exit.connection,
  );
}
