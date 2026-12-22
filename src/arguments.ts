import { parseEndpoint, parsePort } from "./endpoint.js";
import type { Endpoint } from "./endpoint.js";
import { AirlinkError, Exit } from "./errors.js";

export type Command =
  | { kind: "help" }
  | { kind: "version" }
  | { kind: "pair"; endpoint: Endpoint; verbose: boolean }
  | { kind: "pair-qr"; verbose: boolean }
  | { kind: "disconnect"; verbose: boolean }
  | { kind: "connect"; endpoint?: Endpoint; reverse: boolean; port: number; verbose: boolean };

function usage(message: string): never {
  throw new AirlinkError(`${message}\nRun adb-airlink --help for usage.`, Exit.usage);
}

const aliases = new Map([
  ["-h", "--help"],
  ["-v", "--version"],
  ["-a", "--address"],
  ["-qr", "--qr"],
]);

export function parseArgs(argv: string[]): Command {
  const qrShortcut = argv[0] === "qr" || argv[0] === "-qr";
  const pairing = argv[0] === "pair" || qrShortcut;
  const disconnecting = argv[0] === "disconnect";
  let endpoint: Endpoint | undefined;
  let port = 8081;
  const flags = new Set<string>();
  for (let index = pairing || disconnecting ? 1 : 0; index < argv.length; index++) {
    const token = argv[index]!;
    if (!disconnecting && !token.startsWith("-")) {
      if (endpoint) usage("Specify only one address.");
      endpoint = parseEndpoint(token);
      if (!endpoint) usage(pairing
        ? "Pair requires an IPv4:port or [IPv6]:port address."
        : "Unknown command or invalid address. Use IPv4:port or [IPv6]:port.");
      continue;
    }
    const flag = aliases.get(token) ?? token;
    if (flags.has(flag)) usage(`Duplicate option ${flag}.`);
    flags.add(flag);
    switch (flag) {
      case "--help":
      case "--version":
      case "--verbose":
        break;
      case "--qr":
        if (!pairing) usage("--qr is only available with adb-airlink pair.");
        if (qrShortcut) usage("The qr command already selects QR pairing.");
        break;
      case "--no-reverse":
        if (pairing || disconnecting) usage("--no-reverse is only available when connecting.");
        break;
      case "--address": {
        if (pairing) usage("Pass the pairing address directly after pair.");
        if (disconnecting) usage("Disconnect selects from currently connected wireless devices.");
        if (endpoint) usage("Specify only one address.");
        endpoint = parseEndpoint(argv[++index] ?? "");
        if (!endpoint) usage("--address requires an IPv4:port or [IPv6]:port address.");
        break;
      }
      case "--port": {
        if (pairing || disconnecting) usage("--port is only available when connecting.");
        const value = parsePort(argv[++index] ?? "");
        if (value === undefined) usage("--port requires an integer from 1 to 65535.");
        port = value;
        break;
      }
      default:
        usage(token.startsWith("-") ? "Unknown option." : "Unknown command or unexpected argument.");
    }
  }
  if (flags.has("--help") || flags.has("--version")) {
    if (flags.size !== 1 || endpoint || ((pairing || disconnecting) && flags.has("--version"))) {
      usage("Use --help or --version on its own. Subcommands also support --help.");
    }
    return { kind: flags.has("--help") ? "help" : "version" };
  }
  const verbose = flags.has("--verbose");
  if (disconnecting) return { kind: "disconnect", verbose };
  if (pairing) {
    if (qrShortcut || flags.has("--qr")) {
      if (endpoint) usage("Use either a pairing address or --qr.");
      return { kind: "pair-qr", verbose };
    }
    if (!endpoint) usage("Pair requires a pairing address or --qr.");
    return { kind: "pair", endpoint, verbose };
  }
  if (flags.has("--port") && flags.has("--no-reverse")) usage("--port cannot be combined with --no-reverse.");
  return { kind: "connect", endpoint, reverse: !flags.has("--no-reverse"), port, verbose };
}
