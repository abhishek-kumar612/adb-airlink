import { access, realpath, stat } from "node:fs/promises";
import { constants } from "node:fs";
import { delimiter, isAbsolute, join, resolve } from "node:path";
import { AirlinkError, Exit, terminalText } from "../errors.js";
import { succeeded } from "./executor.js";
import type { Adb } from "./executor.js";

function candidates(): string[] {
  const home = process.env.USERPROFILE ?? process.env.HOME;
  const windows = process.platform === "win32";
  const exe = windows ? "adb.exe" : "adb";
  const pathDirs = (process.env.PATH ?? "").split(delimiter)
    .map((entry) => entry.replace(/^"(.*)"$/, "$1"))
    .filter(isAbsolute);
  const sdkDirs = [process.env.ANDROID_HOME, process.env.ANDROID_SDK_ROOT];
  if (windows && process.env.LOCALAPPDATA) sdkDirs.push(join(process.env.LOCALAPPDATA, "Android", "Sdk"));
  if (home && windows) sdkDirs.push(join(home, "AppData", "Local", "Android", "Sdk"));
  if (home && !windows) sdkDirs.push(join(home, process.platform === "darwin" ? "Library/Android/sdk" : "Android/Sdk"));
  return [...new Set([
    ...pathDirs.map((dir) => join(dir, exe)),
    ...sdkDirs.filter((dir): dir is string => Boolean(dir)).map((dir) => resolve(dir, "platform-tools", exe)),
  ])];
}

export async function findAdb(create: (path: string) => Adb, debug: (message: string) => void): Promise<Adb> {
  for (const candidate of candidates()) {
    let path: string;
    try {
      await access(candidate, constants.X_OK);
      if (!(await stat(candidate)).isFile()) continue;
      path = await realpath(candidate);
    } catch {
      continue;
    }
    debug(terminalText(`Trying ${path}`));
    const adb = create(path);
    const result = await adb(["version"], { timeoutMs: 3_000 });
    if (succeeded(result) && /^Android Debug Bridge version \d/im.test(result.stdout)) return adb;
  }
  const setup = process.platform === "win32"
    ? "Add the SDK platform-tools directory (usually %LOCALAPPDATA%\\Android\\Sdk\\platform-tools) to your user Path and reopen the terminal."
    : process.platform === "darwin"
      ? 'Add "$HOME/Library/Android/sdk/platform-tools" to your PATH.'
      : 'Add "$HOME/Android/Sdk/platform-tools" to your PATH or install current platform-tools from Google.';
  throw new AirlinkError(`Could not find a working ADB. Install Android SDK Platform-Tools via Android Studio SDK Manager.\n${setup}\nVerify with adb version.`, Exit.adb);
}
