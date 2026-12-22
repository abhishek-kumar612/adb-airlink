import { isIP } from "node:net";

export interface Endpoint {
  host: string;
  port: number;
  address: string;
}

export function parsePort(value: string): number | undefined {
  const port = Number(value);
  return /^\d+$/.test(value) && port >= 1 && port <= 65535 ? port : undefined;
}

export function parseEndpoint(value: string, allowBareIPv6 = false): Endpoint | undefined {
  const separator = value.lastIndexOf(":");
  if (separator < 1) return;
  const port = parsePort(value.slice(separator + 1));
  if (port === undefined) return;
  const literal = value.slice(0, separator);
  if (isIP(literal) === 4) return { host: literal, port, address: `${literal}:${port}` };

  const bracketed = literal.startsWith("[") && literal.endsWith("]");
  if (!bracketed && !allowBareIPv6) return;
  const v6 = bracketed ? literal.slice(1, -1) : literal;
  const [ip, zone, extra] = v6.split("%");
  if (!ip || isIP(ip) !== 6 || extra !== undefined || (zone !== undefined && !/^[\w.-]+$/.test(zone))) return;

  const canonical = new URL(`http://[${ip}]`).hostname.slice(1, -1);
  const host = zone === undefined ? canonical : `${canonical}%${zone}`;
  return { host, port, address: `[${host}]:${port}` };
}
