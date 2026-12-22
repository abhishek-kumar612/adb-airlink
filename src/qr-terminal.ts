import qrcode from "qrcode-generator";

const quietZone = 4;
const scanInstruction = "Scan from Wireless debugging → Pair device with QR code.";
const waiting = "Waiting for scan. Ctrl+C to cancel.";

interface TerminalSize {
  columns?: number;
  rows?: number;
}

function textRows(columns: number): number {
  // Instructions, two blank lines, status, and the cursor after the final newline.
  return (columns <= scanInstruction.length ? 2 : 1) + 4;
}

function encodeQr(payload: string, correction: "M" | "L") {
  const qr = qrcode(0, correction);
  qr.addData(payload);
  qr.make();
  return qr;
}

export function renderQr(
  payload: string,
  color: boolean,
  { columns = 80, rows = 24 }: TerminalSize = {},
): string {
  const standard = encodeQr(payload, "M");
  const compact = encodeQr(payload, "L");
  const choices = [
    { qr: standard, scale: 2 },
    { qr: compact, scale: 2 },
    { qr: standard, scale: 1 },
    { qr: compact, scale: 1 },
  ];
  const columnsNeeded = ({ qr, scale }: (typeof choices)[number]) => (qr.getModuleCount() + quietZone * 2) * scale;
  // Leave the final column free to avoid wrapping on terminals that wrap at the edge.
  const fit = choices.find((choice) => {
    const size = columnsNeeded(choice);
    return size < columns && Math.ceil(size / 2) + textRows(columns) <= rows;
  }) ?? choices.slice(2).reverse().find((choice) => {
    // In short panes, the compact QR can still be printed and viewed in scrollback or after resizing.
    return columnsNeeded(choice) < columns;
  });
  if (!fit) return "";

  const { qr, scale } = fit;
  const width = qr.getModuleCount();
  const size = (width + quietZone * 2) * scale;
  const dark = (y: number, x: number) => {
    const row = Math.floor(y / scale) - quietZone;
    const col = Math.floor(x / scale) - quietZone;
    return row >= 0 && row < width && col >= 0 && col < width && qr.isDark(row, col);
  };
  const lines: string[] = [];
  for (let row = 0; row < size; row += 2) {
    let line = "";
    let previous = "";
    for (let col = 0; col < size; col++) {
      const top = dark(row, col);
      const bottom = dark(row + 1, col);
      // A half block draws two vertical pixels in each terminal cell.
      if (!color) {
        line += top ? (bottom ? " " : "▄") : (bottom ? "▀" : "█");
        continue;
      }
      const style = `${top ? 30 : 97};${bottom ? 40 : 107}`;
      if (style !== previous) line += `\x1b[${style}m`;
      line += "▀";
      previous = style;
    }
    lines.push(color ? line + "\x1b[0m" : line);
  }
  return lines.join("\n");
}

export function formatPairingQr(
  payload: string, color: boolean, { columns = 80, rows = 24 }: TerminalSize = {},
): string {
  const qr = renderQr(payload, color, { columns, rows });
  if (!qr) return `Widen the terminal to see the pairing QR.\n${waiting}\n`;
  const instruction = columns <= scanInstruction.length
    ? "Scan from Wireless debugging\n→ Pair device with QR code."
    : scanInstruction;
  const status = qr.split("\n").length + textRows(columns) <= rows
    ? waiting
    : `Expand the pane to see the full QR.\n${waiting}`;
  return `${instruction}\n\n${qr}\n\n${status}\n`;
}

export function showPairingQr(payload: string, output = process.stdout): () => void {
  const color = process.env.NO_COLOR === undefined && process.env.TERM !== "dumb";
  let previous: string | undefined;
  const draw = () => {
    const screen = formatPairingQr(payload, color, { columns: output.columns, rows: output.rows });
    if (screen === previous) return;
    output.write(screen);
    previous = screen;
  };
  draw();
  output.on("resize", draw);
  return () => output.off("resize", draw);
}
