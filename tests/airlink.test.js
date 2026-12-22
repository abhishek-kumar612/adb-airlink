import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { tmpdir } from "node:os";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { promisify } from "node:util";
import { parseArgs } from "../dist/arguments.js";
import { parseEndpoint, parsePort } from "../dist/endpoint.js";
import { parseServices, discover } from "../dist/adb/discovery.js";
import { disconnectWireless } from "../dist/adb/disconnect.js";
import { connect, findWirelessTargets, matchingDevice, parseDevices, startServer } from "../dist/adb/connection.js";
import { findAdb } from "../dist/adb/executable.js";
import { createAdb } from "../dist/adb/executor.js";
import { pair } from "../dist/adb/pairing.js";
import { pairWithQr } from "../dist/adb/qr-pairing.js";
import { reversePort } from "../dist/adb/reverse.js";
import { formatPairingQr, renderQr, showPairingQr } from "../dist/qr-terminal.js";
import { chooseDisconnectDevice, chooseTarget } from "../dist/terminal.js";

const mdns = await readFile(new URL("fixtures/mdns.txt", import.meta.url), "utf8");
const devices = await readFile(new URL("fixtures/devices.txt", import.meta.url), "utf8");
const signal = new AbortController().signal;
const endpoint = parseEndpoint("192.168.1.10:41235");
const target = { endpoint, service: "adb-PIXEL9-QXjCrW" };
const fixture = (text = "") => `List of devices attached\n${text}\n`;
const ok = (stdout = "") => ({ code: 0, stdout, stderr: "" });
const direct = `${endpoint.address} device model:Pixel_9 transport_id:2`;
const failure = { code: 1, stdout: "", stderr: "error" };

function script(t, ...steps) {
  return t.mock.fn(async (args) => {
    const step = steps.shift();
    assert.ok(step, `Unexpected command: ${args.join(" ")}`);
    assert.deepEqual(args, step[0]);
    return step[1];
  });
}

test("validates ports, IPv4, bracketed IPv6, and scoped IPv6", () => {
  for (const port of ["0", "65536", "1.5", "1e3", "+80", " 80", ""]) assert.equal(parsePort(port), undefined);
  assert.equal(parsePort("1"), 1);
  assert.equal(parsePort("65535"), 65535);
  assert.equal(endpoint.address, "192.168.1.10:41235");
  assert.equal(parseEndpoint("[2001:0DB8:0::2]:065535").address, "[2001:db8::2]:65535");
  assert.equal(parseEndpoint("[fe80::1%eth0]:5555").host, "fe80::1%eth0");
  for (const address of ["host:123", "256.0.0.1:1", "127.000.0.1:80", "::1:5555", "[127.0.0.1]:80", "[::1]:+1", "127.0.0.1:80&whoami", "[fe80::1%x%y]:80"]) {
    assert.equal(parseEndpoint(address), undefined, address);
  }
});

test("parses and deduplicates TLS connection advertisements with CRLF or LF", () => {
  const expected = [target, { endpoint: parseEndpoint("[2001:db8::2]:35101"), service: "adb-TABLET-12345" }];
  for (const output of [mdns, mdns.replace(/\r?\n/g, "\r\n")]) assert.deepEqual(parseServices(output), expected);
  assert.deepEqual(parseServices("unexpected output\n"), []);
  assert.equal(parseServices("tablet _adb-tls-connect._tcp 2001:db8::2:35101")[0].endpoint.address, "[2001:db8::2]:35101");
});

test("parses online, offline, and unauthorized devices and matches exact services", () => {
  const parsed = parseDevices(devices.replace(/\r?\n/g, "\r\n"));
  assert.deepEqual(parsed.map(({ status }) => status), ["device", "device", "offline", "unauthorized"]);
  assert.equal(matchingDevice(target, parsed).model, "Pixel 9");
  assert.equal(matchingDevice({ endpoint }, parsed), undefined);
  assert.equal(matchingDevice({ ...target, service: "adb-PIXEL9" }, parsed), undefined);
  assert.deepEqual(parseDevices("error: server offline"), []);
  assert.deepEqual(parseDevices(fixture("bogus something\n\x1b[31m device")), []);
});

test("finds ADB in PATH then SDK directories and probes each executable", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "airlink-adb-"));
  const originals = { PATH: process.env.PATH, ANDROID_HOME: process.env.ANDROID_HOME, ANDROID_SDK_ROOT: process.env.ANDROID_SDK_ROOT };
  t.after(async () => {
    for (const [key, val] of Object.entries(originals)) {
      if (val === undefined) delete process.env[key];
      else process.env[key] = val;
    }
    await rm(root, { recursive: true, force: true });
  });
  const exe = process.platform === "win32" ? "adb.exe" : "adb";
  const paths = [join(root, "on path"), join(root, "home", "platform-tools"), join(root, "sdk", "platform-tools")];
  for (const dir of paths) {
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, exe), "mock fixture", { mode: 0o755 });
  }
  process.env.PATH = [join(root, "absent"), paths[0]].join(delimiter);
  process.env.ANDROID_HOME = join(root, "home");
  process.env.ANDROID_SDK_ROOT = join(root, "sdk");
  const create = t.mock.fn((path) => async (args) => {
    assert.deepEqual(args, ["version"]);
    return path.endsWith(join("sdk", "platform-tools", exe)) ? ok("Android Debug Bridge version 1.0.41\n") : ok("not adb");
  });
  await findAdb(create, () => {});
  const expected = await Promise.all(paths.map((dir) => realpath(join(dir, exe))));
  assert.deepEqual(create.mock.calls.map(({ arguments: [path] }) => path), expected);
  await assert.rejects(findAdb(() => async () => failure, () => {}), { exitCode: 3 });
});

test("retries discovery and caps empty results at five attempts", async (t) => {
  const command = ["mdns", "services"];
  const adb = script(t, [command, failure], [command, ok("unknown")], [command, ok(mdns)]);
  assert.equal((await discover(adb, signal, { delayMs: 0 })).length, 2);
  const empty = t.mock.fn(async () => ok());
  await assert.rejects(discover(empty, signal, { delayMs: 0 }), { exitCode: 4, message: /No wireless devices/ });
  assert.equal(empty.mock.callCount(), 5);
});

test("selects one automatically, refuses ambiguous non-TTY runs, and reprompts", async () => {
  const targets = parseServices(mdns);
  const input = new PassThrough();
  const output = new PassThrough();
  const cancellation = new AbortController();
  assert.equal(await chooseTarget([targets[0]], [], cancellation, input, output), targets[0]);
  await assert.rejects(chooseTarget(targets, [], cancellation, input, output), { exitCode: 4, message: /--address/ });
  input.isTTY = output.isTTY = true;
  let displayed = "";
  output.on("data", (chunk) => { displayed += chunk.toString(); });
  const choosing = chooseTarget(targets, parseDevices(devices), cancellation, input, output);
  input.write("3\n2\n");
  assert.equal(await choosing, targets[1]);
  assert.match(displayed, /Invalid selection/);
  assert.match(displayed, /41235.*\(device\)/);
  assert.match(displayed, /35101.*\(offline\)/);
});

test("Ctrl+C closes interactive selection", async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  input.isTTY = output.isTTY = true;
  const cancellation = new AbortController();
  const choosing = chooseTarget(parseServices(mdns), [], cancellation, input, output);
  input.write("\x03");
  await assert.rejects(choosing, { name: "AbortError" });
});

test("reuses the verified mDNS serial without issuing adb connect", async (t) => {
  const adb = script(t, [["devices", "-l"], ok(devices)]);
  const result = await connect(adb, target, signal);
  assert.equal(result.reused, true);
  assert.equal(result.device.serial, "adb-PIXEL9-QXjCrW._adb-tls-connect._tcp");
  assert.equal(adb.mock.callCount(), 1);
});

test("an empty mDNS listing still allows the default workflow to reuse wireless ADB and forward Metro", async (t) => {
  const list = [["devices", "-l"], ok(devices)];
  const serial = "adb-PIXEL9-QXjCrW._adb-tls-connect._tcp";
  const args = ["-s", serial, "reverse"];
  const adb = script(t, list, [["mdns", "services"], ok("List of discovered mdns services\r\n")],
    list, [[...args, "tcp:8081", "tcp:8081"], ok()],
    [[...args, "--list"], ok("UsbFfs tcp:8081 tcp:8081\r\n")], list);
  const { targets, devices: snapshot } = await findWirelessTargets(adb, signal);
  assert.deepEqual(targets, [{ serial, service: target.service }]);
  const selected = await chooseTarget(targets, snapshot, new AbortController());
  const result = await connect(adb, selected, signal);
  assert.equal(result.reused, true);
  assert.equal(result.device.serial, serial);
  await reversePort(adb, result.device, 8081);
  assert.equal(adb.mock.callCount(), 6);
});

test("merges advertised and online devices without silently selecting among several", async (t) => {
  const serial = "adb-SECOND-123._adb-tls-connect._tcp.local.";
  const adb = script(t, [["devices", "-l"], ok(devices + `\n${serial} device model:Second_Phone\r\n`)],
    [["mdns", "services"], ok(mdns)]);
  const { targets, devices: snapshot } = await findWirelessTargets(adb, signal);
  assert.deepEqual(targets, [...parseServices(mdns), { serial, service: "adb-SECOND-123" }]);
  await assert.rejects(
    chooseTarget(targets, snapshot, new AbortController(), new PassThrough(), new PassThrough()),
    { exitCode: 4, message: /--address/ },
  );
});

test("an online device selected without an advertisement must still be online before reuse", async (t) => {
  const selected = { serial: "adb-PIXEL9-QXjCrW._adb-tls-connect._tcp", service: "adb-PIXEL9-QXjCrW" };
  const adb = script(t, [["devices", "-l"], ok(fixture("emulator-5554 device"))]);
  await assert.rejects(connect(adb, selected, signal), { exitCode: 5, message: /disconnected/ });
});

test("disconnects the current wireless serial and leaves USB and emulator transports alone", async (t) => {
  const serial = "adb-PIXEL9-QXjCrW._adb-tls-connect._tcp";
  const list = ["devices", "-l"];
  const unrelated = "usb-001 device usb:1-2\nemulator-5554 device";
  const initial = ok(fixture(`${unrelated}\n${serial} device model:Pixel_9`));
  const adb = script(t, [list, initial], [["disconnect", serial], ok(`disconnected ${serial}`)],
    [list, initial], [list, ok(fixture(unrelated))]);
  const selected = await disconnectWireless(adb, signal, async () => assert.fail("Unexpected selection"), 0);
  assert.equal(selected.serial, serial);
  assert.equal(adb.mock.callCount(), 4);
});

test("does nothing if no wireless transport is currently listed", async (t) => {
  const adb = script(t, [["devices", "-l"], ok(fixture("emulator-5554 device\nother device usb:1-2"))]);
  assert.equal(await disconnectWireless(adb, signal, async () => assert.fail("Unexpected selection")), undefined);
  assert.equal(adb.mock.callCount(), 1);
});

test("requires selection with several transports and disconnects only the chosen address", async (t) => {
  const list = ["devices", "-l"];
  const remaining = "adb-PIXEL9-QXjCrW._adb-tls-connect._tcp device model:Pixel_9";
  const address = "[2001:db8::2]:35101";
  const snapshot = [list, ok(fixture(`${remaining}\n${address} offline model:Tablet`))];
  const cancellation = new AbortController();
  const input = new PassThrough();
  const output = new PassThrough();
  const nonInteractive = script(t, snapshot);
  await assert.rejects(disconnectWireless(nonInteractive, signal, (choices) =>
    chooseDisconnectDevice(choices, cancellation, input, output)), { exitCode: 4, message: /interactive terminal/ });
  assert.equal(nonInteractive.mock.callCount(), 1);
  input.isTTY = output.isTTY = true;
  output.on("data", (chunk) => {
    if (chunk.toString().includes("Select a device")) setImmediate(() => input.write("2\n"));
  });
  const adb = script(t, snapshot, snapshot, [["disconnect", address], ok()], [list, ok(fixture(remaining))]);
  const selected = await disconnectWireless(adb, signal, (choices) =>
    chooseDisconnectDevice(choices, cancellation, input, output));
  assert.equal(selected.serial, address);
  assert.equal(adb.mock.callCount(), 4);
});

test("verifies disconnection despite a native error and reports a transport that stays listed", async (t) => {
  const list = ["devices", "-l"];
  const snapshot = [list, ok(fixture(direct))];
  const args = ["disconnect", endpoint.address];
  const select = async () => assert.fail("Unexpected selection");
  const departed = script(t, snapshot, [args, failure], [list, ok(fixture())]);
  assert.equal((await disconnectWireless(departed, signal, select)).serial, endpoint.address);
  const persistent = script(t, snapshot, [args, ok()], snapshot, snapshot, snapshot, snapshot);
  await assert.rejects(disconnectWireless(persistent, signal, select, 0), { exitCode: 5, message: /still listed/ });
});

test("verifies the endpoint after connecting, even if the connect output is unexpected", async (t) => {
  const list = ["devices", "-l"];
  const adb = script(t, [list, ok(fixture("emulator-5554 device"))], [["connect", endpoint.address], failure],
    [list, ok(fixture())], [list, ok(fixture(direct))]);
  const result = await connect(adb, { endpoint }, signal, 0);
  assert.equal(result.reused, false);
  assert.equal(result.device.serial, endpoint.address);
});

test("resets only the verified stale direct transport", async (t) => {
  const list = ["devices", "-l"];
  const connectArgs = ["connect", endpoint.address];
  const offline = ok(fixture(`${endpoint.address} offline\n192.168.1.80:44511 offline`));
  const adb = script(t, [list, offline], [connectArgs, ok("already connected")], [list, offline], [list, offline],
    [["disconnect", endpoint.address], ok()], [connectArgs, ok()], [list, ok(fixture(direct))]);
  assert.equal((await connect(adb, target, signal, 0)).device.status, "device");
});

test("reports unauthorized, offline, refused, and timed out devices", async (t) => {
  const list = ["devices", "-l"];
  for (const [entry, reply, message] of [
    [`${endpoint.address} unauthorized`, ok(), /unauthorized/],
    ["adb-PIXEL9-QXjCrW._adb-tls-connect._tcp offline", ok(), /offline/],
    ["", ok("cannot connect: Connection refused"), /refused/],
    ["", { ...failure, failure: "Timed out after 10s" }, /timed out/],
  ]) {
    const snapshot = [list, ok(fixture(entry))];
    const adb = script(t, [list, ok(fixture())], [["connect", endpoint.address], reply], snapshot, snapshot, snapshot, snapshot);
    await assert.rejects(connect(adb, target, signal, 0), { exitCode: 5, message });
  }
});

test("reports ADB server failure", async (t) => {
  await assert.rejects(startServer(script(t, [["start-server"], failure])), { exitCode: 3 });
});

test("verifies the requested reverse mapping and uses the resolved serial", async (t) => {
  const device = matchingDevice(target, parseDevices(devices));
  const args = ["-s", device.serial, "reverse"];
  const list = [["devices", "-l"], ok(devices)];
  const apply = [...args, "tcp:8082", "tcp:8082"];
  await reversePort(script(t, [apply, ok()], [[...args, "--list"], ok("UsbFfs tcp:8082 tcp:8082\r\n")], list), device, 8082);
  await assert.rejects(reversePort(script(t, [apply, ok()], [[...args, "--list"], ok("UsbFfs tcp:8082 tcp:8081")], list), device, 8082),
    { exitCode: 6, message: /Wireless ADB is connected/ });
  await assert.rejects(reversePort(script(t, [apply, failure], list), device, 8082), { exitCode: 6 });
  await assert.rejects(reversePort(script(t, [apply, failure], [["devices", "-l"], ok(fixture())]), device, 8082),
    { exitCode: 5, message: /disconnected/ });
});

test("requires explicit pairing success even on a zero exit status", async (t) => {
  const args = ["pair", endpoint.address];
  const adb = script(t, [args, ok(`Enter pairing code: Successfully paired to ${endpoint.address} [guid=adb-PIXEL9]\r\n`)]);
  await pair(adb, endpoint);
  assert.deepEqual(adb.mock.calls[0].arguments[1], { pairing: "interactive", timeoutMs: 120_000 });
  await assert.rejects(pair(script(t, [args, ok("Failed: Wrong password")]), endpoint), { exitCode: 7 });
});

test("pairing errors suggest reconnecting a saved pairing and leave raw ADB output private", async (t) => {
  const args = ["pair", endpoint.address];
  for (const [result, reason] of [
    [ok("Enter pairing code: Failed: Wrong password or connection was dropped. secret-test-code"), /rejected the pairing code/],
    [{ ...failure, stderr: "error: protocol fault (couldn't read status message): secret-test-code" }, /protocol error/],
    [{ ...failure, failure: "Timed out after 20s" }, /timed out/],
    [ok("Enter pairing code: secret-test-code"), /did not confirm pairing/],
  ]) {
    const adb = script(t, [args, result]);
    await assert.rejects(pair(adb, endpoint, { code: "secret-test-code" }), (error) => {
      assert.equal(error.exitCode, 7);
      assert.match(error.message, reason);
      assert.match(error.message, /already under Paired devices.*run adb-airlink to connect/);
      assert.doesNotMatch(error.message, /secret-test-code/);
      return true;
    });
  }
});

test("QR pairing waits for the matching service and sends its code only through stdin options", async () => {
  const address = "[2001:db8::5]:37123";
  let request;
  let polls = 0;
  const adb = async (args, options) => {
    if (args[0] === "mdns") {
      assert.deepEqual(args, ["mdns", "services"]);
      const otherServices = `${request.service} _adb-tls-connect._tcp 192.168.1.5:36353\n` +
        "studio-other _adb-tls-pairing._tcp 192.168.1.4:37123\n";
      polls++;
      return ok(polls === 1 ? otherServices :
        `${otherServices}${request.service}._adb-tls-pairing._tcp.local. _adb-tls-pairing._tcp. ${address}\r\n`);
    }
    assert.deepEqual(args, ["pair", address]);
    assert.deepEqual(options, { pairing: { code: request.code }, timeoutMs: 20_000 });
    return ok(`Enter pairing code: Successfully paired to ${address} [guid=adb-PIXEL9]`);
  };
  const result = await pairWithQr(adb, signal, (payload) => {
    const match = /^WIFI:T:ADB;S:(studio-[a-f0-9]{10});P:([\w-]{10});;$/.exec(payload);
    assert.ok(match);
    request = { service: match[1], code: match[2] };
  }, { pollIntervalMs: 0 });
  assert.equal(result.address, address);
  assert.equal(polls, 2);
});

test("QR pairing expires or cancels without attempting to pair an unrelated service", async () => {
  const adb = async (args) => {
    assert.deepEqual(args, ["mdns", "services"]);
    return ok("studio-other _adb-tls-pairing._tcp 192.168.1.5:37123");
  };
  await assert.rejects(pairWithQr(adb, signal, () => {}, { scanTimeoutMs: 10, pollIntervalMs: 1 }),
    { exitCode: 7, message: /Pair device with pairing code/ });
  const cancellation = new AbortController();
  const pairing = pairWithQr(adb, cancellation.signal, () => {}, { pollIntervalMs: 100 });
  cancellation.abort();
  await assert.rejects(pairing, { name: "AbortError" });
});

test("renders a compact QR with a light quiet zone and supports NO_COLOR", () => {
  const payload = "WIFI:T:ADB;S:studio-0123456789;P:1234567890;;";
  const colored = renderQr(payload, true);
  const rows = colored.split("\n");
  const modules = rows.map((row) => row.replace(/\x1b\[[0-9;]+m/g, ""));
  assert.ok(rows[0].startsWith("\x1b[97;107m"));
  assert.ok(modules.every((row) => row.length === modules[0].length && row.length < 60));
  const plain = renderQr(payload, false);
  assert.doesNotMatch(plain, /\x1b/);
  assert.match(plain, /[█▀▄]/);
});

test("enlarges pairing codes in taller terminals without wrapping or cutting the quiet zone", () => {
  const payload = "WIFI:T:ADB;S:studio-0123456789;P:1234567890;;";
  const compact = renderQr(payload, false, { columns: 80, rows: 28 }).split("\n");
  const large = renderQr(payload, false, { columns: 120, rows: 50 }).split("\n");
  assert.equal(large[0].length, compact[0].length * 2);
  assert.ok(large.slice(0, 4).every((row) => /^█+$/.test(row)));
  assert.ok(large.slice(-4).every((row) => /^█+$/.test(row)));
  assert.ok(large.every((row) => row.startsWith("█".repeat(8)) && row.endsWith("█".repeat(8))));

  const standardWidth = renderQr(payload, false, { columns: 80, rows: 44 }).split("\n");
  assert.ok(standardWidth[0].length > compact[0].length);
  assert.ok(standardWidth.every((row) => row.length < 80));
  assert.ok(standardWidth.length + 5 <= 44);
});

test("spaces the QR away from the text and prints a compact code in short panes", () => {
  const payload = "WIFI:T:ADB;S:studio-0123456789;P:1234567890;;";
  const size = { columns: 85, rows: 10 };
  const qr = renderQr(payload, false, size);
  assert.match(qr, /[█▀▄]/);
  const screen = formatPairingQr(payload, false, size);
  assert.ok(screen.includes(`QR code.\n\n${qr}\n\nExpand the pane`));
  assert.match(formatPairingQr(payload, false, { columns: 30, rows: 10 }), /Widen the terminal/);
});

test("redraws the active pairing code on resize and stops when pairing ends", () => {
  const payload = "WIFI:T:ADB;S:studio-0123456789;P:1234567890;;";
  const output = new PassThrough();
  output.columns = 30;
  output.rows = 10;
  let text = "";
  output.on("data", (data) => { text += data.toString(); });
  const stop = showPairingQr(payload, output);
  assert.match(text, /Widen the terminal/);
  output.columns = 120;
  output.rows = 50;
  output.emit("resize");
  assert.match(text, /QR code\.\n\n/);
  assert.match(text, /Waiting for scan\. Ctrl\+C to cancel\./);
  const drawn = text;
  output.emit("resize");
  assert.equal(text, drawn);
  stop();
  output.rows = 10;
  output.emit("resize");
  assert.equal(text, drawn);
});

test("subprocess sends QR code through stdin and filters pairing output from diagnostics", async () => {
  const messages = [];
  const code = "test-only-code";
  const adb = createAdb(process.execPath, signal, (message) => messages.push(message));
  const result = await adb(["-e", "process.stdin.pipe(process.stdout)"], {
    pairing: { code },
    timeoutMs: 2_000,
  });
  assert.equal(result.stdout.trim(), code);
  assert.equal(result.code, 0);
  assert.ok(messages.every((message) => !message.includes(code)));
});

test("executor uses literal arguments, times out, handles spawn errors, and aborts", async () => {
  const adb = createAdb(process.execPath, signal, () => {});
  const payload = "a & b | echo c";
  assert.equal((await adb(["-e", "console.log(process.argv[1])", payload])).stdout.trim(), payload);
  const hanging = ["-e", "setInterval(() => {}, 1000)"];
  assert.match((await adb(hanging, { timeoutMs: 100 })).failure, /Timed out/);
  assert.equal((await createAdb(join(tmpdir(), "airlink-no-exe"), signal, () => {})([])).failure, "ENOENT");
  const cancellation = new AbortController();
  const pending = createAdb(process.execPath, cancellation.signal, () => {})(hanging);
  cancellation.abort();
  await assert.rejects(pending, { name: "AbortError" });
});

test("CLI argument validation and packaged entry point", async () => {
  assert.deepEqual(parseArgs([]), { kind: "connect", endpoint: undefined, reverse: true, port: 8081, verbose: false });
  assert.deepEqual(parseArgs(["--address", endpoint.address, "--port", "8082", "--verbose"]),
    { kind: "connect", endpoint, reverse: true, port: 8082, verbose: true });
  assert.equal(parseArgs(["pair", "[::1]:40001", "--verbose"]).kind, "pair");
  assert.deepEqual(parseArgs(["pair", "--qr", "--verbose"]), { kind: "pair-qr", verbose: true });
  assert.deepEqual(parseArgs(["disconnect", "--verbose"]), { kind: "disconnect", verbose: true });
  assert.deepEqual(parseArgs(["disconnect", "--help"]), { kind: "help" });
  assert.equal(parseArgs(["--no-reverse"]).reverse, false);
  for (const argv of [["--foo"], ["--port"], ["--port", "0"], ["--address"], ["pair"], ["pair", endpoint.address, "123456"],
    ["--port", "8081", "--no-reverse"], ["--address", endpoint.address, "--address", endpoint.address], ["--help", "--version"],
    ["--qr"], ["pair", "--qr", endpoint.address], ["disconnect", "--address", endpoint.address],
    ["disconnect", "--port", "8081"], ["disconnect", endpoint.address], ["disconnect", "--version"]]) {
    assert.throws(() => parseArgs(argv), { exitCode: 2 });
  }
  const launch = promisify(execFile);
  assert.match((await launch(process.execPath, ["dist/cli.js", "-h"])).stdout, /--no-reverse/);
  const { version } = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal((await launch(process.execPath, ["dist/cli.js", "-v"])).stdout.trim(), version);
  await assert.rejects(launch(process.execPath, ["dist/cli.js", "--bogus"]), { code: 2, stderr: /Unknown option/ });
  await assert.rejects(launch(process.execPath, ["dist/cli.js", "pair", "--qr"]), { code: 7, stderr: /interactive terminal/ });
});

test("short commands resolve to the same connection and pairing options", async () => {
  const addr = "[2001:db8::2]:41235";
  const long = parseArgs(["--address", addr, "--no-reverse"]);
  assert.deepEqual(parseArgs([addr, "--no-reverse"]), long);
  assert.deepEqual(parseArgs(["-a", addr, "--no-reverse"]), long);
  const qr = parseArgs(["pair", "--qr", "--verbose"]);
  for (const tokens of [["qr"], ["-qr"], ["pair", "-qr"]]) {
    assert.deepEqual(parseArgs([...tokens, "--verbose"]), qr);
  }
  assert.deepEqual(parseArgs(["qr", "--help"]), { kind: "help" });
  for (const tokens of [[addr, "-a", addr], ["--address", addr, addr], [addr, addr],
    ["qr", addr], ["qr", "--qr"], ["-a", "bad"], ["192.168.1.5:65536"]]) {
    assert.throws(() => parseArgs(tokens), { exitCode: 2 });
  }
  const launch = promisify(execFile);
  await assert.rejects(launch(process.execPath, ["dist/cli.js", "qr"]), { code: 7, stderr: /interactive terminal/ });
  await assert.rejects(launch(process.execPath, ["dist/cli.js", "-qr"]), { code: 7, stderr: /interactive terminal/ });
});
