export const Exit = {
  usage: 2,
  adb: 3,
  discovery: 4,
  connection: 5,
  reverse: 6,
  pairing: 7,
  interrupted: 130,
} as const;

export class AirlinkError extends Error {
  constructor(message: string, readonly exitCode: number) {
    super(message);
  }
}

// Keep terminal escape sequences, control characters, and bidi markers out of diagnostics.
export function terminalText(value: string): string {
  return value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ").trim();
}
