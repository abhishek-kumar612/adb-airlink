import { AirlinkError, Exit } from "../errors.js";
import { listDevices } from "./connection.js";
import type { Device } from "./connection.js";
import { succeeded } from "./executor.js";
import type { Adb } from "./executor.js";

export async function reversePort(adb: Adb, device: Device, port: number): Promise<void> {
  const socket = `tcp:${port}`;
  const args = ["-s", device.serial, "reverse"];
  const configured = await adb([...args, socket, socket]);
  const listed = succeeded(configured) ? await adb([...args, "--list"]) : undefined;
  const verified = listed && succeeded(listed) && listed.stdout.split(/\r?\n/).some((line) => {
    const fields = line.trim().split(/\s+/);
    return fields.length === 3 && fields[1] === socket && fields[2] === socket;
  });
  const current = (await listDevices(adb)).find(({ serial }) => serial === device.serial);
  if (current?.status !== "device") {
    throw new AirlinkError(
      `The wireless device ${current ? `became ${current.status}` : "disconnected"} during Metro setup. Check Wireless debugging and retry.`,
      Exit.connection,
    );
  }
  if (!verified) {
    throw new AirlinkError(
      `Wireless ADB is connected, but Metro reverse forwarding on port ${port} could not be verified. Retry with --verbose or use --no-reverse for a connection without Metro.`,
      Exit.reverse,
    );
  }
}
