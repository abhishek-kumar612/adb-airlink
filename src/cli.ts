#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import { parseArgs } from "./arguments.js";
import { connect, findWirelessTargets, startServer } from "./adb/connection.js";
import { disconnectWireless } from "./adb/disconnect.js";
import { targetLabel } from "./adb/discovery.js";
import type { Target } from "./adb/discovery.js";
import { createAdb } from "./adb/executor.js";
import { findAdb } from "./adb/executable.js";
import { pair } from "./adb/pairing.js";
import { pairWithQr } from "./adb/qr-pairing.js";
import { reversePort } from "./adb/reverse.js";
import { AirlinkError, Exit, terminalText } from "./errors.js";
import type { Endpoint } from "./endpoint.js";
import { chooseDisconnectDevice, chooseTarget, report } from "./terminal.js";

const help = `adb-airlink

Discover and connect a paired Android device over Wi-Fi.

Usage
  adb-airlink [<ip:port>] [--port <number> | --no-reverse] [--verbose]
  adb-airlink qr [--verbose]
  adb-airlink pair --qr [--verbose]
  adb-airlink pair <ip:port> [--verbose]
  adb-airlink disconnect [--verbose]
  adb-airlink --help | --version

Options
  -a, --address <ip:port>  Connect directly using the connection address
  --port <number>         Reverse the given Metro port (default 8081)
  --no-reverse            Skip Metro reverse forwarding
  --verbose               Show ADB diagnostics
  -h, --help              Show this help
  -v, --version           Show the installed package version

You can also type -qr in place of qr. Use [IPv6]:port for IPv6.
When pairing by code, use the address in the Android pairing dialog.
`;

async function run(cancellation: AbortController): Promise<void> {
  const { signal } = cancellation;
  const command = parseArgs(process.argv.slice(2));
  if (command.kind === "help") {
    process.stdout.write(help);
    return;
  }
  if (command.kind === "version") {
    const metadata = await readFile(new URL("../package.json", import.meta.url), "utf8");
    console.log(JSON.parse(metadata).version);
    return;
  }
  if (command.kind === "pair" && !process.stdin.isTTY) {
    throw new AirlinkError("Pairing requires an interactive terminal for the ADB code prompt.", Exit.pairing);
  }
  if (command.kind === "pair-qr" && !process.stdout.isTTY) {
    throw new AirlinkError("QR pairing requires an interactive terminal to display the code.", Exit.pairing);
  }
  const debug = (message: string) => {
    if (command.verbose) report("debug", message);
  };
  const adb = await findAdb((executable) => createAdb(executable, signal, debug), debug);
  report("ok", "ADB detected");
  await startServer(adb);

  if (command.kind === "disconnect") {
    const device = await disconnectWireless(adb, signal, (devices) => chooseDisconnectDevice(devices, cancellation));
    if (device) report("ok", `Disconnected ${terminalText(device.model ?? device.serial)}. Pairing is still saved.`);
    else report("ok", "No wireless devices are connected.");
    return;
  }

  if (command.kind === "pair" || command.kind === "pair-qr") {
    let endpoint: Endpoint;
    if (command.kind === "pair") {
      endpoint = command.endpoint;
      await pair(adb, endpoint);
    } else {
      const { showPairingQr } = await import("./qr-terminal.js");
      let stopShowing: (() => void) | undefined;
      try {
        endpoint = await pairWithQr(adb, signal, (payload) => {
          stopShowing = showPairingQr(payload);
        });
      } finally {
        stopShowing?.();
      }
    }
    report("ok", `Paired with ${endpoint.address}`);
    console.log("The pairing port and connection port are different. Run adb-airlink to discover and connect your device.");
    return;
  }

  let target: Target;
  if (command.endpoint) {
    target = { endpoint: command.endpoint };
  } else {
    const { targets, devices } = await findWirelessTargets(adb, signal);
    report("ok", targets.length === 1 ? "Wireless device found" : `${targets.length} wireless devices found`);
    target = await chooseTarget(targets, devices, cancellation);
  }
  const { device, reused } = await connect(adb, target, signal);
  report("ok", `${reused ? "Reused wireless connection to" : "Connected to"} ${targetLabel(target)}`);
  report("ok", `Device verified: ${terminalText(device.model ?? device.serial)}`);
  if (command.reverse) {
    await reversePort(adb, device, command.port);
    report("ok", `Metro port ${command.port} forwarded`);
  }
  console.log("\nYour Android device is ready for development.");
}

const cancellation = new AbortController();
const interrupt = () => cancellation.abort();
process.on("SIGINT", interrupt);
try {
  await run(cancellation);
} catch (error) {
  if (cancellation.signal.aborted) {
    report("warning", "Interrupted.");
    process.exitCode = Exit.interrupted;
  } else if (error instanceof AirlinkError) {
    report("error", error.message);
    process.exitCode = error.exitCode;
  } else {
    report("error", "Unexpected error. Run with --verbose for details.");
    if (process.argv.includes("--verbose") && error instanceof Error) report("debug", terminalText(error.message));
    process.exitCode = 1;
  }
} finally {
  process.removeListener("SIGINT", interrupt);
}
