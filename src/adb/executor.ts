import { spawn } from "node:child_process";
import { terminalText } from "../errors.js";

export interface AdbOptions {
  timeoutMs?: number;
  pairing?: "interactive" | { code: string };
}

export interface AdbResult {
  code: number | null;
  stdout: string;
  stderr: string;
  failure?: string;
}

export type Adb = (args: readonly string[], options?: AdbOptions) => Promise<AdbResult>;

export function createAdb(executable: string, signal: AbortSignal, debug: (message: string) => void): Adb {
  return (args, { timeoutMs = 8_000, pairing } = {}) => {
    signal.throwIfAborted();
    debug(terminalText(`adb ${args.join(" ")}`));
    return new Promise<AdbResult>((resolve) => {
      const env = { ...process.env };
      if (pairing) delete env.ADB_TRACE;
      const child = spawn(executable, args, {
        env,
        shell: false,
        windowsHide: true,
        stdio: [pairing === "interactive" ? "inherit" : pairing ? "pipe" : "ignore", "pipe", "pipe"],
      });
      let stdout = "";
      let stderr = "";
      let bytes = 0;
      let prompted = false;
      let failure: string | undefined;
      const stop = (reason: string) => {
        failure ??= reason;
        child.kill("SIGKILL");
        child.stdin?.destroy();
        child.stdout?.destroy();
        child.stderr?.destroy();
      };
      const interrupt = () => stop("Interrupted");
      const timer = setTimeout(() => stop(`Timed out after ${timeoutMs / 1_000}s`), timeoutMs);
      signal.addEventListener("abort", interrupt, { once: true });
      const collect = (chunk: Buffer, output: "stdout" | "stderr") => {
        bytes += chunk.length;
        if (bytes > 1024 * 1024) {
          stop("ADB output exceeded 1 MiB");
          return;
        }
        if (output === "stderr") stderr += chunk.toString();
        else stdout += chunk.toString();
        if (pairing === "interactive" && !prompted && stdout.includes("Enter pairing code:")) {
          prompted = true;
          process.stdout.write("Enter pairing code: ");
        }
      };
      child.stdout?.on("data", (chunk: Buffer) => collect(chunk, "stdout"));
      child.stderr?.on("data", (chunk: Buffer) => collect(chunk, "stderr"));
      child.on("error", (error: NodeJS.ErrnoException) => {
        failure ??= error.code ?? "Could not run ADB";
      });
      if (pairing && pairing !== "interactive") {
        child.stdin?.on("error", () => { failure ??= "Could not send the one-time code to ADB"; });
        child.stdin?.end(`${pairing.code}\n`);
      }
      child.once("close", (code) => {
        clearTimeout(timer);
        signal.removeEventListener("abort", interrupt);
        debug(terminalText(failure ?? `ADB exit code ${code}`));
        if (!pairing) {
          for (const output of [stdout, stderr]) {
            const message = terminalText(output).slice(0, 2_000);
            if (message) debug(message);
          }
        }
        resolve({ code, stdout, stderr, failure });
      });
    }).then((result) => {
      signal.throwIfAborted();
      return result;
    });
  };
}

export function succeeded(result: AdbResult): boolean {
  return result.code === 0 && !result.failure;
}
