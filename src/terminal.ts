import { createInterface } from "node:readline";
import { matchingDevice } from "./adb/connection.js";
import type { Device } from "./adb/connection.js";
import { targetLabel } from "./adb/discovery.js";
import type { Target } from "./adb/discovery.js";
import { AirlinkError, Exit, terminalText } from "./errors.js";

export function report(level: "ok" | "warning" | "error" | "debug", message: string): void {
  const stream = level === "ok" ? process.stdout : process.stderr;
  const color = stream.isTTY && process.env.NO_COLOR === undefined && process.env.TERM !== "dumb";
  const style = {
    ok: ["32", "✔", "[ok]"],
    warning: ["33", "!", "[warning]"],
    error: ["31", "✖", "[error]"],
    debug: ["90", "·", "[debug]"],
  }[level];
  const prefix = color ? `\x1b[${style[0]}m${style[1]}\x1b[0m` : style[2];
  stream.write(`${prefix} ${message}\n`);
}

export function selectionIndex(answer: string, count: number): number | undefined {
  const value = answer.trim();
  const index = Number(value);
  return /^\d+$/.test(value) && index >= 1 && index <= count ? index - 1 : undefined;
}

export async function chooseTarget(
  targets: Target[], devices: Device[], cancellation: AbortController,
  input = process.stdin, output = process.stdout,
): Promise<Target> {
  return selectWireless(targets, (target) => {
    const status = matchingDevice(target, devices)?.status ?? "not connected";
    return `${target.service ?? "Wireless device"}  ${targetLabel(target)}  (${status})`;
  }, cancellation, {
    title: "Wireless devices",
    nonInteractive: "Choose one with adb-airlink --address <ip:port>. If only the service serial is shown, " +
      "use the IP address and port on that device’s Wireless debugging screen.",
    noSelection: "No device selected. Retry or use --address <ip:port>.",
  }, input, output);
}

export function chooseDisconnectDevice(
  devices: Device[], cancellation: AbortController, input = process.stdin, output = process.stdout,
): Promise<Device> {
  return selectWireless(devices, (device) => {
    const model = device.model ? `${terminalText(device.model)}  ` : "";
    return `${model}${device.serial}  (${device.status})`;
  }, cancellation, {
    title: "Wireless devices to disconnect",
    nonInteractive: "Run adb-airlink disconnect in an interactive terminal to select one.",
    noSelection: "No device selected for disconnection.",
  }, input, output);
}

async function selectWireless<T>(
  options: T[],
  label: (option: T) => string,
  cancellation: AbortController,
  messages: { title: string; nonInteractive: string; noSelection: string },
  input: typeof process.stdin,
  output: typeof process.stdout,
): Promise<T> {
  if (options.length === 1) return options[0]!;
  const choices = options.map((option, index) => `  ${index + 1}. ${label(option)}`).join("\n");
  if (!input.isTTY || !output.isTTY) {
    throw new AirlinkError(
      `Multiple wireless devices found. ${messages.nonInteractive}\n${choices}`,
      Exit.discovery,
    );
  }
  cancellation.signal.throwIfAborted();
  const reader = createInterface({ input, output, terminal: true });
  const close = () => reader.close();
  reader.on("SIGINT", () => cancellation.abort());
  cancellation.signal.addEventListener("abort", close, { once: true });
  const prompt = `Select a device (1-${options.length}): `;
  try {
    output.write(`${messages.title}\n${choices}\n${prompt}`);
    for await (const answer of reader) {
      const index = selectionIndex(answer, options.length);
      if (index !== undefined) return options[index]!;
      output.write(`Invalid selection. ${prompt}`);
    }
    cancellation.signal.throwIfAborted();
    throw new AirlinkError(messages.noSelection, Exit.discovery);
  } finally {
    cancellation.signal.removeEventListener("abort", close);
    reader.close();
  }
}
