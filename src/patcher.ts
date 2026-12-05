import { $ } from "bun";
import { randomBytes } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { copyFile, mkdir, open, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { APP, DATA_DIR, resolveSpaPath } from "./config";
import { readZipEntryText, updateZipEntries } from "./zip";

const SCRIPT_NAME = "lyrics-translator.js";
const MARKER = "data-lyrics-translator";
const TAG_PATTERN = /<script[^>]*data-lyrics-translator[^>]*><\/script>/g;
const HASH_PATTERN = /data-lyrics-translator="([0-9a-f]+)"/;
const ANCHOR = '<script defer="defer" src="/xpui-snapshot.js">';

type PatchState = { version: string; patchedHash: string | null };

const safeRealpath = (path: string) => {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
};

const sanitizeVersion = (value: string) => value.trim().replace(/[^A-Za-z0-9._-]/g, "_") || "unknown";

export const hashFile = async (path: string, salt = "") =>
  new Bun.CryptoHasher("sha256").update(await Bun.file(path).arrayBuffer()).update(salt).digest("hex").slice(0, 16);

export async function loadToken(dataDir: string) {
  const path = join(dataDir, "auth-token");
  const read = async () => (await Bun.file(path).text().catch(() => "")).trim();
  const saved = await read();
  if (saved) return saved;
  const token = randomBytes(32).toString("hex");
  await mkdir(dataDir, { recursive: true });
  try {
    await writeFile(path, token, { mode: 0o600, flag: "wx" });
    return token;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  await Bun.sleep(100);
  const raced = await read();
  if (raced) return raced;
  await writeFile(path, token, { mode: 0o600 });
  return token;
}

function findInfoPlist(app: string, spa: string) {
  const candidates = [join(app, "Contents/Info.plist"), join(dirname(dirname(dirname(spa))), "Info.plist")];
  return candidates.find((candidate) => existsSync(candidate)) ?? null;
}

async function runText(cmd: string[], env?: Record<string, string>, timeoutMs = 4_000) {
  const child = Bun.spawn(cmd, {
    env: env ? { ...process.env, ...env } : process.env,
    stdout: "pipe",
    stderr: "ignore",
    windowsHide: true,
  });
  const timer = setTimeout(() => {
    try {
      child.kill();
    } catch {}
  }, timeoutMs);
  try {
    const [text, code] = await Promise.all([new Response(child.stdout).text(), child.exited]);
    return code === 0 ? text.trim() : "";
  } finally {
    clearTimeout(timer);
  }
}

export function formatPatchError(spa: string, error: unknown, platform: NodeJS.Platform = process.platform, execPath = process.execPath) {
  const err = error as NodeJS.ErrnoException;
  const message = err?.message || String(error);
  const reason = err?.code && !message.startsWith(`${err.code}:`) ? `${err.code}: ${message}` : message;
  if (platform === "darwin") {
    return new Error(
      `could not update ${spa}: ${reason}. If macOS blocked it, turn on App Management for ${safeRealpath(execPath)} in System Settings.`,
    );
  }
  if (platform === "win32") {
    return new Error(
      `could not update ${spa}: ${reason}. Close Spotify completely if it is locking the file, or check folder permissions (Microsoft Store Spotify cannot be patched).`,
    );
  }
  return new Error(
    `could not update ${spa}: ${reason}. Grant write permission with: sudo chmod a+wr "${dirname(spa)}" "${spa}" (Snap Spotify is read-only and cannot be patched).`,
  );
}

export function createPatcher({
  app,
  dataDir,
  platform = process.platform,
}: {
  app: string;
  dataDir: string;
  platform?: NodeJS.Platform;
}) {
  const spa = resolveSpaPath(app, platform);

  const readSpa = async () => new Uint8Array(await Bun.file(spa).arrayBuffer());
  const readIndex = async () => readZipEntryText(await readSpa(), "index.html");

  async function spotifyVersion() {
    const plist = findInfoPlist(app, spa);
    if (plist) {
      if (process.platform === "darwin") {
        const value = (await $`defaults read ${plist} CFBundleShortVersionString`.quiet().nothrow().text()).trim();
        if (value) return sanitizeVersion(value);
      }
      const xml = await Bun.file(plist).text().catch(() => "");
      const match = xml.match(/<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/);
      if (match?.[1]) return sanitizeVersion(match[1]);
    }

    const baseDir = basename(dirname(spa)).toLowerCase() === "apps" ? dirname(dirname(spa)) : app;
    if (platform === "win32") {
      const exe = join(baseDir, "Spotify.exe");
      if (existsSync(exe)) {
        const value = await runText(
          ["powershell.exe", "-NoProfile", "-Command", "(Get-Item -LiteralPath $env:SLT_SPOTIFY_EXE).VersionInfo.ProductVersion"],
          { SLT_SPOTIFY_EXE: exe },
        ).catch(() => "");
        if (value) return sanitizeVersion(value);
      }
    }

    if (platform === "linux") {
      const bin = existsSync(join(baseDir, "spotify")) ? join(baseDir, "spotify") : Bun.which("spotify");
      if (bin) {
        const value = await runText([bin, "--version"], { DISPLAY: "" }, 3_000).catch(() => "");
        const match = value.match(/(\d+\.\d+\.\d+(?:\.\d+)?)/);
        if (match?.[1]) return sanitizeVersion(match[1]);
      }
    }

    return `spa-${(await hashFile(spa)).slice(0, 12)}`;
  }

  async function backup(version: string) {
    const target = join(dataDir, `xpui-${version}.spa`);
    if (await Bun.file(target).exists()) return;
    await mkdir(dataDir, { recursive: true });
    await copyFile(spa, target);
    const others = (await readdir(dataDir))
      .filter((name) => /^xpui-.+\.spa$/.test(name))
      .map((name) => join(dataDir, name))
      .filter((path) => path !== target);
    const byAge = await Promise.all(others.map(async (path) => ({ path, mtime: (await stat(path)).mtimeMs })));
    await Promise.all(byAge.sort((a, b) => b.mtime - a.mtime).slice(1).map(({ path }) => rm(path)));
  }

  async function writeSpa(bytes: Uint8Array) {
    const tmp = join(dirname(spa), `.xpui-${randomBytes(4).toString("hex")}.tmp`);
    try {
      await writeFile(tmp, bytes);
      await rename(tmp, spa);
    } catch (error) {
      await rm(tmp, { force: true }).catch(() => {});
      throw formatPatchError(spa, error, platform);
    }
  }

  async function checkWritable() {
    const probe = join(dirname(spa), `.slt-probe-${randomBytes(4).toString("hex")}.tmp`);
    try {
      const handle = await open(spa, "r+");
      await handle.close();
      await writeFile(probe, "");
      await rm(probe, { force: true });
    } catch (error) {
      await rm(probe, { force: true }).catch(() => {});
      throw formatPatchError(spa, error, platform);
    }
  }

  async function patchState(): Promise<PatchState> {
    const index = await readIndex();
    return {
      version: await spotifyVersion(),
      patchedHash: index.match(HASH_PATTERN)?.[1] ?? (index.includes(MARKER) ? "" : null),
    };
  }

  async function apply(scriptPath: string) {
    if (!(await Bun.file(scriptPath).exists())) throw new Error(`script not found: ${scriptPath}`);
    const [original, scriptBytes, version, token] = await Promise.all([
      readSpa(),
      Bun.file(scriptPath).bytes(),
      spotifyVersion(),
      loadToken(dataDir),
    ]);
    const index = readZipEntryText(original, "index.html");
    const hash = await hashFile(scriptPath, token);
    if (!index.includes(MARKER)) await backup(version);

    const tag = `<script defer="defer" src="/${SCRIPT_NAME}" ${MARKER}="${hash}" data-slt-token="${token}"></script>`;
    const clean = index.replace(TAG_PATTERN, "");
    const patched = clean.includes(ANCHOR) ? clean.replace(ANCHOR, tag + ANCHOR) : clean.replace("</body>", `${tag}</body>`);

    const updated = updateZipEntries(original, {
      "index.html": patched,
      [SCRIPT_NAME]: scriptBytes,
    });
    await writeSpa(updated);
    return { version, hash };
  }

  async function restore() {
    const original = await readSpa();
    const index = readZipEntryText(original, "index.html");
    if (!index.includes(MARKER)) return false;
    const restored = updateZipEntries(original, {
      "index.html": index.replace(TAG_PATTERN, ""),
      [SCRIPT_NAME]: null,
    });
    await writeSpa(restored);
    return true;
  }

  return { spa, patchState, checkWritable, apply, restore };
}

export const spotify = createPatcher({ app: APP, dataDir: DATA_DIR });
