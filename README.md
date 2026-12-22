# adb-airlink

Connect to Android devices over Wi-Fi from your terminal. Scan a QR code to pair, then run `adb-airlink` to find and connect to your phone.

## Install

```sh
npm install --global adb-airlink
```

Use a [maintained Node.js LTS release](https://nodejs.org/en/about/previous-releases) and current [Android SDK Platform-Tools](https://developer.android.com/tools/releases/platform-tools) on Windows, macOS, or Linux. Check that `adb version` works before connecting. If ADB is missing, add the SDK's `platform-tools` directory to your `PATH` and reopen the terminal.

## Pair and connect

1. Put your phone and computer on the same Wi-Fi network. On Android 11 or later, enable **Developer options → Wireless debugging**. [Android setup guide](https://developer.android.com/tools/adb#connect-to-a-device-over-wi-fi)
2. Run `adb-airlink qr`. On your phone, tap **Pair device with QR code** and scan the terminal. If the code is partly out of view, expand the terminal while it waits.
3. Run `adb-airlink` to connect. If several devices appear, select your phone. Run `adb devices -l` to confirm it shows status `device`.

Use `adb-airlink disconnect` to end the wireless connection. Your pairing stays saved for next time.

## If discovery is unavailable

Use **IP address & Port** from the main Wireless debugging screen. Replace the example with the address currently shown on your phone:

```sh
adb-airlink 192.168.1.10:41235
```

If QR pairing fails and your computer is missing from **Paired devices**, tap **Pair device with pairing code**. Run `adb-airlink pair 192.168.1.10:37123` with the address from that dialog and enter the code when prompted. Use the main screen's connection port when you connect afterward.

## Connection options

adb-airlink sets up and verifies reverse forwarding on port 8081 by default.

| Option | What it does |
| --- | --- |
| `--port 8082` | Forward another port. Use the same port on your development server. |
| `--no-reverse` | Connect without forwarding. |
| `--verbose` | Show ADB diagnostics. |
| `--help` | Show all commands and options. |

Use `adb-airlink --version` to check your installed version. Use `npm uninstall --global adb-airlink` to remove it.

## Troubleshooting

- **No devices found**. Check that Wireless debugging is on. If `adb mdns services` lists no connection address, connect directly using the address from the phone.
- **Connection refused or timed out**. Check the current port on the phone. It can change after restarting Wireless debugging. Some Wi-Fi networks block traffic between connected devices.
- **Pairing failed**. If your computer is already listed under **Paired devices**, run `adb-airlink` to connect.
- **Forwarding failed**. Use `adb devices -l` to find the device serial, then run `adb -s SERIAL reverse --list` and check that the forwarded port matches your development server.

## Development

```sh
pnpm install --frozen-lockfile
pnpm run typecheck
pnpm test
npm pack --dry-run
```

Tests use mocked ADB responses. For a local install, run `npm pack` and install the resulting tarball. Before releasing changes, test pairing, connection, reconnection, and disconnection on a real phone with USB unplugged.

## Privacy and license

Pairing codes go to ADB through standard input. adb-airlink keeps them out of command arguments, diagnostics, and files. The CLI sends no telemetry.

[MIT](LICENSE)
