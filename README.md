# adb-airlink

Pair Android devices with a QR code, find them over Wi-Fi, and manage wireless ADB connections from your terminal.

## Requirements

- A [maintained Node.js LTS release](https://nodejs.org/en/about/previous-releases), such as Node.js 22, on Windows, macOS, or Linux. The CLI remains compatible with Node.js 20, which has reached end of life.
- [Android SDK Platform-Tools](https://developer.android.com/tools/releases/platform-tools). Install them from Android Studio's **SDK Manager → SDK Tools**. Run `adb version` to check your installation.
- Android 11 or later with **Developer options → Wireless debugging** enabled. Put the phone and computer on the same Wi-Fi network. [Android setup guide](https://developer.android.com/tools/adb#connect-to-a-device-over-wi-fi)

If ADB is missing, add your SDK's `platform-tools` directory to `PATH` and reopen the terminal. Typical SDK locations are `%LOCALAPPDATA%\Android\Sdk` on Windows, `~/Library/Android/sdk` on macOS, and `~/Android/Sdk` on Linux.

## Install

Once available on npm, install with `npm install --global adb-airlink` or run on demand with `npx adb-airlink`. For unpublished builds, use the local tarball steps below.

## Pair and connect

1. Run `adb-airlink qr`. On your phone, open **Wireless debugging → Pair device with QR code** and scan the terminal. If the QR is partly out of view, expand the terminal while it waits.
2. After pairing, run `adb-airlink` to connect. Choose your device if several appear.
3. Run `adb-airlink disconnect` when you want to end the wireless connection. The pairing stays saved.

**If QR pairing fails**, choose **Pair device with pairing code** on the phone. Run `adb-airlink pair 192.168.1.10:37123` with the address from that dialog, then enter the code at the prompt.

**If automatic discovery fails**, use **IP address & Port** on the main Wireless debugging screen. For example, run `adb-airlink 192.168.1.10:41235` with your current connection address. This port is separate from the pairing port and can change when Wireless debugging restarts. Use brackets for IPv6, as in `adb-airlink "[2001:db8::2]:41235"`.

## Options

Connecting sets up and verifies reverse forwarding on port 8081 by default.

| Option | What it does |
| --- | --- |
| `--port 8082` | Forward a different port. Use the same port in your development server. |
| `--no-reverse` | Connect without forwarding. |
| `--verbose` | Print ADB diagnostics. |
| `--help` | List commands and options. |
| `--version` | Show the installed version. |

## Troubleshooting

- **No devices found**. Check that Wireless debugging is on. If `adb mdns services` lists no connection address, connect using the current address from your phone.
- **Pairing failed or device unauthorized**. Check **Paired devices** on the phone. If your computer is already listed, try connecting. Pair again if the computer is missing.
- **Connection refused or timed out**. Recheck the phone's current IP and connection port. If they are correct, try a Wi-Fi network that lets connected devices reach each other.
- **Forwarding failed**. Check the selected serial with `adb devices -l` and inspect its mappings with `adb -s SERIAL reverse --list`.

Exit codes are `0` for success, `1` for an unexpected error, `2` for invalid arguments, `3` for ADB issues, `4` for discovery or selection, `5` for connection or disconnection, `6` for forwarding, `7` for pairing, and `130` for interruption.

## Build and test locally

Use pnpm 12 for development. From the project directory, run:

```sh
pnpm install --frozen-lockfile
pnpm run typecheck
pnpm test
npm pack --dry-run
npm pack
npm install --global ./adb-airlink-1.0.0.tgz
adb-airlink --version
```

`pnpm test` builds the CLI and runs tests with mocked ADB responses. For an editable global link, run `pnpm run build` followed by `npm link`. Remove either local install with `npm uninstall --global adb-airlink`.

### Check with a real phone

- Disconnect USB, pair and connect, then check for status `device` in `adb devices -l`. Verify `tcp:8081 tcp:8081` with `adb -s SERIAL reverse --list`, using the exact listed serial.
- Start your React Native project with `npm start` or your Expo development build with `npx expo start --dev-client --localhost --port 8081`. Open the app and check Fast Refresh, reload, and debugging over Wi-Fi. [React Native device guide](https://reactnative.dev/docs/running-on-device) · [Expo development builds](https://docs.expo.dev/develop/development-builds/use-development-builds/)
- Before release, check both pairing methods, a changed connection port after restarting Wireless debugging, reconnecting after a phone reboot, multiple-device selection, direct connections, a custom forwarded port, disconnect, and failure messages. Verify the installed CLI from another directory.

## Privacy and license

Pairing codes go to ADB through standard input. adb-airlink keeps them out of command arguments, diagnostics, and files. Treat the QR code like a pairing code. The CLI sends no telemetry.

Licensed under the [MIT license](LICENSE).
