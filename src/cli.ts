import { $ } from "bun";
import { realpathSync } from "node:fs";
import { mkdir, open, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { DATA_DIR, EXTENSION, LAUNCHD_LABEL, LOG_FILE, ROOT, STATE_FILE, SYSTEMD_UNIT, WINDOWS_TASK } from "./config";
import type { DaemonState } from "./daemon";
import { hashFile, loadToken, spotify } from "./patcher";
import { applyUpdate, currentVersion, isNewer, latestRelease } from "./updater";

const PLIST = join(homedir(), "Library/LaunchAgents", `${LAUNCHD_LABEL}.plist`);
const SYSTEMD_PATH = join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "systemd/user", SYSTEMD_UNIT);
const WINDOWS_VBS = join(DATA_DIR, "start-daemon.vbs");
const DOMAIN = `gui/${process.getuid?.()}`;

const bunBin = () => Bun.which("bun") ?? process.execPath;
const realBunBin = () => {
  try {
    return realpathSync(bunBin());
  } catch {
    return bunBin();
  }
};

const escapeXml = (value: string) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const unescapeXml = (value: string) => value.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
const escapeSystemdArg = (value: string) => value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/%/g, "%%");
const escapeSystemdValue = (value: string) => value.replace(/%/g, "%%");
const escapeVbs = (value: string) => {
  if (/[\r\n]/.test(value)) throw new Error("path cannot contain line breaks");
  return value.replace(/"/g, '""');
};

const buildServicePath = (bin: string) => {
  const defaults =
    process.platform === "darwin"
      ? [dirname(bin), "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"]
      : [dirname(bin), "/usr/local/bin", "/usr/bin", "/bin"];
  const current = (process.env.PATH ?? "").split(delimiter).filter(Boolean);
  return [...new Set([...defaults, ...current])].join(delimiter);
};

export function renderLaunchdPlist(bin: string, root: string, logPath: string) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LAUNCHD_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${escapeXml(bin)}</string>
    <string>${escapeXml(join(root, "src/daemon.ts"))}</string>
  </array>
  <key>WorkingDirectory</key><string>${escapeXml(root)}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>${escapeXml(buildServicePath(bin))}</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>${escapeXml(logPath)}</string>
  <key>StandardErrorPath</key><string>${escapeXml(logPath)}</string>
</dict>
</plist>
`;
}

export function renderSystemdUnit(bin: string, root: string, logPath: string) {
  return `[Unit]
Description=Spotify Lyrics Translator Daemon
After=network-online.target

[Service]
Type=simple
WorkingDirectory=${escapeSystemdValue(root)}
ExecStart="${escapeSystemdArg(bin)}" "${escapeSystemdArg(join(root, "src/daemon.ts"))}"
Restart=always
RestartSec=3
StandardOutput=append:${escapeSystemdValue(logPath)}
StandardError=append:${escapeSystemdValue(logPath)}
Environment="PATH=${escapeSystemdArg(buildServicePath(bin))}"

[Install]
WantedBy=default.target
`;
}

export function renderWindowsVbs(bin: string, root: string) {
  const daemon = `${root.replace(/[\\/]+$/, "")}\\src\\daemon.ts`;
  return `Set shell = CreateObject("WScript.Shell")\r\nSet env = shell.Environment("Process")\r\nenv("SLT_LOG_TO_FILE") = "1"\r\nshell.CurrentDirectory = "${escapeVbs(root)}"\r\nshell.Run """${escapeVbs(bin)}"" ""${escapeVbs(daemon)}""", 0, False\r\n`;
}

async function readDaemonState(): Promise<DaemonState | null> {
  try {
    return (await Bun.file(STATE_FILE).json()) as DaemonState;
  } catch {
    return null;
  }
}

function isPidRunning(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function readServiceRoot() {
  if (process.platform === "darwin") {
    const xml = await Bun.file(PLIST).text().catch(() => "");
    const raw = xml.match(/<key>WorkingDirectory<\/key>\s*<string>([^<]+)<\/string>/)?.[1];
    return raw ? unescapeXml(raw) : null;
  }
  if (process.platform === "linux") {
    const unit = await Bun.file(SYSTEMD_PATH).text().catch(() => "");
    const match = unit.match(/^WorkingDirectory=(.+)$/m);
    return match?.[1]?.replace(/%%/g, "%") ?? null;
  }
  if (process.platform === "win32") {
    const vbs = await Bun.file(WINDOWS_VBS).text().catch(() => "");
    return vbs.match(/shell\.CurrentDirectory\s*=\s*"([^"]+)"/)?.[1]?.replace(/""/g, '"') ?? null;
  }
  return null;
}

async function stopWindowsDaemon() {
  const state = await readDaemonState();
  if (!state || !Number.isInteger(state.pid) || state.pid <= 0 || !isPidRunning(state.pid)) return;
  const pid = state.pid;
  const check = Bun.spawn(
    [
      "powershell.exe",
      "-NoProfile",
      "-Command",
      `$p = Get-CimInstance Win32_Process -Filter "ProcessId = ${pid}"; if ($p -and $p.CommandLine -like "*daemon.ts*") { Stop-Process -Id ${pid} -Force }`,
    ],
    { stdout: "ignore", stderr: "ignore", windowsHide: true },
  );
  await check.exited;
  await Bun.sleep(300);
}

async function startService() {
  const bin = bunBin();
  await mkdir(DATA_DIR, { recursive: true });
  if (process.platform === "darwin") {
    await mkdir(dirname(PLIST), { recursive: true });
    await $`launchctl bootout ${DOMAIN}/${LAUNCHD_LABEL}`.quiet().nothrow();
    for (let i = 0; i < 20; i++) {
      const stillLoaded = await $`launchctl print ${DOMAIN}/${LAUNCHD_LABEL}`.quiet().nothrow();
      if (stillLoaded.exitCode !== 0) break;
      await Bun.sleep(150);
    }
    await writeFile(PLIST, renderLaunchdPlist(bin, ROOT, LOG_FILE));
    await $`launchctl enable ${DOMAIN}/${LAUNCHD_LABEL}`.quiet().nothrow();
    let bootstrapped = await $`launchctl bootstrap ${DOMAIN} ${PLIST}`.quiet().nothrow();
    if (bootstrapped.exitCode !== 0) {
      await Bun.sleep(500);
      bootstrapped = await $`launchctl bootstrap ${DOMAIN} ${PLIST}`.quiet().nothrow();
    }
    if (bootstrapped.exitCode !== 0) {
      const reason = bootstrapped.stderr.toString().trim() || `exit code ${bootstrapped.exitCode}`;
      throw new Error(`launchctl bootstrap failed: ${reason}`);
    }
    console.log(`installed ${PLIST}`);
    return;
  }
  if (process.platform === "linux") {
    await mkdir(dirname(SYSTEMD_PATH), { recursive: true });
    await writeFile(SYSTEMD_PATH, renderSystemdUnit(bin, ROOT, LOG_FILE));
    await $`systemctl --user daemon-reload`;
    await $`systemctl --user enable --now ${SYSTEMD_UNIT}`;
    console.log(`installed ${SYSTEMD_PATH}`);
    return;
  }
  if (process.platform === "win32") {
    await stopWindowsDaemon();
    await writeFile(WINDOWS_VBS, renderWindowsVbs(bin, ROOT));
    const create = Bun.spawn(
      ["schtasks", "/Create", "/F", "/SC", "ONLOGON", "/TN", WINDOWS_TASK, "/TR", `wscript.exe "${WINDOWS_VBS}"`],
      { stdout: "pipe", stderr: "pipe", windowsHide: true },
    );
    const code = await create.exited;
    if (code !== 0) {
      const err = (await new Response(create.stderr).text()).trim();
      throw new Error(`schtasks failed (${code}): ${err}`);
    }
    const runner = Bun.spawn(["wscript.exe", WINDOWS_VBS], {
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
      detached: true,
      windowsHide: true,
    });
    runner.unref();
    console.log(`installed scheduled task ${WINDOWS_TASK} (${WINDOWS_VBS})`);
    return;
  }
  throw new Error(`unsupported platform: ${process.platform}`);
}

async function restartService() {
  if (process.platform === "darwin") {
    await $`launchctl kickstart -k ${DOMAIN}/${LAUNCHD_LABEL}`;
    return;
  }
  if (process.platform === "linux") {
    await $`systemctl --user restart ${SYSTEMD_UNIT}`;
    return;
  }
  if (process.platform === "win32") {
    await stopWindowsDaemon();
    const runner = Bun.spawn(["wscript.exe", WINDOWS_VBS], {
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
      detached: true,
      windowsHide: true,
    });
    runner.unref();
    return;
  }
  throw new Error(`unsupported platform: ${process.platform}`);
}

async function uninstallService() {
  if (process.platform === "darwin") {
    await $`launchctl bootout ${DOMAIN}/${LAUNCHD_LABEL}`.quiet().nothrow();
    await rm(PLIST, { force: true });
    return;
  }
  if (process.platform === "linux") {
    await $`systemctl --user disable --now ${SYSTEMD_UNIT}`.quiet().nothrow();
    await rm(SYSTEMD_PATH, { force: true });
    await $`systemctl --user daemon-reload`.quiet().nothrow();
    return;
  }
  if (process.platform === "win32") {
    const del = Bun.spawn(["schtasks", "/Delete", "/F", "/TN", WINDOWS_TASK], {
      stdout: "ignore",
      stderr: "ignore",
      windowsHide: true,
    });
    await del.exited;
    await stopWindowsDaemon();
    await rm(WINDOWS_VBS, { force: true });
    return;
  }
  throw new Error(`unsupported platform: ${process.platform}`);
}

async function waitForDaemonState(sinceMs: number, timeoutMs = 8_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const state = await readDaemonState();
    if (state && state.root === ROOT && Date.parse(state.updatedAt) >= sinceMs) return state;
    await Bun.sleep(250);
  }
  return readDaemonState();
}

async function openMacAppManagement(binPath: string) {
  await $`open "x-apple.systempreferences:com.apple.preference.security?Privacy_AppBundles"`.quiet().nothrow();
  await $`open -R ${binPath}`.quiet().nothrow();
}

async function verifyDaemonPatch(sinceMs: number, { allowFallbackApply = false } = {}) {
  const state = await waitForDaemonState(sinceMs);
  if (!state) {
    console.log("daemon started; check bun run status in a moment");
    return;
  }
  if (state.canWrite && state.patchedHash) {
    console.log(`patched Spotify ${state.spotifyVersion} (${state.patchedHash}), auto-repatch permission verified`);
    return;
  }
  if (!state.lastPatchError) return;

  console.error(`daemon patch check failed: ${state.lastPatchError}`);
  if (process.platform === "darwin" && /App Management|EPERM|EACCES/i.test(state.lastPatchError)) {
    const realBin = realBunBin();
    if (allowFallbackApply) {
      try {
        const applied = await spotify.apply(EXTENSION);
        console.log(`applied immediate patch to Spotify ${applied.version} (${applied.hash}) using current shell permission`);
      } catch {}
    }
    console.log(`macOS App Management permission is still needed for background auto-repatch: ${realBin}`);
    console.log("add and enable that bun binary in System Settings -> Privacy & Security -> App Management, then run: bun run restart-agent");
    if (process.env.SLT_NO_OPEN !== "1") await openMacAppManagement(realBin);
  }
}

async function install() {
  const startedAt = Date.now();
  await startService();
  await verifyDaemonPatch(startedAt, { allowFallbackApply: true });
}

async function restart() {
  const startedAt = Date.now();
  await restartService();
  console.log("restarted");
  await verifyDaemonPatch(startedAt);
}

async function logs() {
  if (!(await Bun.file(LOG_FILE).exists())) {
    console.log(`waiting for ${LOG_FILE}`);
  } else {
    const content = await Bun.file(LOG_FILE).text();
    const lines = content.split(/\r?\n/);
    const tail = lines.slice(-51).join("\n");
    if (tail) process.stdout.write(tail.endsWith("\n") ? tail : `${tail}\n`);
  }
  let offset = (await stat(LOG_FILE).catch(() => null))?.size ?? 0;
  for (;;) {
    await Bun.sleep(500);
    const info = await stat(LOG_FILE).catch(() => null);
    if (!info) continue;
    if (info.size < offset) offset = 0;
    if (info.size === offset) continue;
    const handle = await open(LOG_FILE, "r");
    try {
      const length = info.size - offset;
      const chunk = Buffer.alloc(length);
      await handle.read(chunk, 0, length, offset);
      offset = info.size;
      process.stdout.write(chunk);
    } finally {
      await handle.close();
    }
  }
}

async function update() {
  const [current, latest] = await Promise.all([currentVersion(), latestRelease()]);
  if (!latest || !isNewer(latest, current)) {
    console.log(`up to date (v${current})`);
    return;
  }
  const result = await applyUpdate(latest);
  if (result.status === "skipped") {
    console.log(`update to ${latest} skipped: ${result.reason}`);
    return;
  }
  console.log(`updated ${current} to ${result.to}`);
  const startedAt = Date.now();
  await restartService().catch(() => {});
  await verifyDaemonPatch(startedAt);
  console.log("restart Spotify to load the new extension");
}

async function status() {
  const [patch, daemonState, serviceRoot, token] = await Promise.all([
    spotify.patchState().catch((error) => ({ error: String(error) })),
    readDaemonState(),
    readServiceRoot(),
    loadToken(DATA_DIR).catch(() => ""),
  ]);
  const expectedHash = token ? await hashFile(EXTENSION, token).catch(() => null) : null;
  const running = daemonState ? isPidRunning(daemonState.pid) : false;
  console.log({
    platform: process.platform,
    spa: spotify.spa,
    ...patch,
    expectedHash,
    upToDate: "patchedHash" in patch && expectedHash !== null ? patch.patchedHash === expectedHash : false,
    daemon: {
      running,
      pid: daemonState?.pid ?? null,
      root: daemonState?.root ?? null,
      serviceRoot,
      canWrite: daemonState?.canWrite ?? null,
      lastPatchError: daemonState?.lastPatchError ?? null,
    },
  });
}

async function uninstall() {
  await uninstallService();
  console.log("uninstalled");
}

if (import.meta.main) {
  const commands: Record<string, () => Promise<unknown>> = {
    apply: async () => console.log(await spotify.apply(EXTENSION)),
    restore: async () => console.log((await spotify.restore()) ? "restored" : "not patched"),
    status,
    install,
    restart,
    logs,
    update,
    version: async () => console.log(`v${await currentVersion()}`),
    uninstall,
  };

  const command = commands[process.argv[2] ?? ""];
  if (!command) {
    console.error(`usage: bun src/cli.ts <${Object.keys(commands).join("|")}>`);
    process.exit(1);
  }
  await command();
}
