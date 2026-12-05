import { afterAll, beforeAll, expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, readdir, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPatcher, formatPatchError, loadToken } from "../src/patcher";
import { createZipArchive, readZipEntryText, updateZipEntries } from "../src/zip";

const INDEX = '<!doctype html><html><head></head><body><script defer="defer" src="/xpui-snapshot.js"></script></body></html>';
const INFO_PLIST = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>CFBundleShortVersionString</key><string>9.9.9</string></dict></plist>`;

let root: string;
let patcher: ReturnType<typeof createPatcher>;
let spa: string;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "slt-test-"));
  const app = join(root, "Spotify.app");
  const apps = join(app, "Contents/Resources/Apps");
  await mkdir(apps, { recursive: true });
  await writeFile(join(app, "Contents/Info.plist"), INFO_PLIST);
  spa = join(apps, "xpui.spa");
  await writeFile(spa, createZipArchive({ "index.html": INDEX, "xpui-snapshot.js": "void 0;" }));
  patcher = createPatcher({ app, dataDir: join(root, "data"), platform: "darwin" });
  if (!patcher.spa.startsWith(root)) throw new Error("test patcher must not point at the real Spotify app");
});

afterAll(() => rm(root, { recursive: true, force: true }));

const readEntry = async (path: string, name: string) => readZipEntryText(new Uint8Array(await Bun.file(path).arrayBuffer()), name);
const index = () => readEntry(spa, "index.html");

test("apply injects the script before xpui and backs up the original", async () => {
  const script = join(root, "a.js");
  await writeFile(script, "console.log(1);");
  const { hash } = await patcher.apply(script);

  const html = await index();
  expect(html.indexOf("lyrics-translator.js")).toBeLessThan(html.indexOf("xpui-snapshot.js"));
  expect(await readEntry(spa, "lyrics-translator.js")).toBe("console.log(1);");
  expect((await patcher.patchState()).patchedHash).toBe(hash);
  expect(await Bun.file(join(root, "data/xpui-9.9.9.spa")).exists()).toBe(true);
});

test("the injected tag carries the install token, kept private on disk", async () => {
  const token = await loadToken(join(root, "data"));
  expect(token).toMatch(/^[0-9a-f]{64}$/);
  expect(await index()).toContain(`data-slt-token="${token}"`);
  if (process.platform !== "win32") expect((await stat(join(root, "data/auth-token"))).mode & 0o777).toBe(0o600);
  expect(await loadToken(join(root, "data"))).toBe(token);
});

test("a new Spotify version keeps only its backup and the newest older one", async () => {
  const data = join(root, "data-prune");
  await mkdir(data);
  for (const [name, age] of [["xpui-1.spa", 3], ["xpui-2.spa", 2], ["xpui-3.spa", 1]] as const) {
    await writeFile(join(data, name), "old");
    const when = new Date(Date.now() - age * 86_400_000);
    await utimes(join(data, name), when, when);
  }
  await writeFile(join(data, "cache.sqlite"), "keep");
  const app = join(root, "Spotify.app");
  await patcher.restore();
  await createPatcher({ app, dataDir: data, platform: "darwin" }).apply(join(root, "a.js"));
  expect((await readdir(data)).sort()).toEqual(["auth-token", "cache.sqlite", "xpui-3.spa", "xpui-9.9.9.spa"]);
});

test("an empty token file is replaced instead of crashing the daemon", async () => {
  const data = join(root, "data-empty-token");
  await mkdir(data);
  await writeFile(join(data, "auth-token"), "");
  const token = await loadToken(data);
  expect(token).toMatch(/^[0-9a-f]{64}$/);
  expect(await loadToken(data)).toBe(token);
});

test("reapplying replaces the tag instead of stacking it", async () => {
  const script = join(root, "b.js");
  await writeFile(script, "console.log(2);");
  await patcher.apply(script);
  expect((await index()).match(/lyrics-translator\.js/g)?.length).toBe(1);
});

test("apply and checkWritable report the App Management fix when Spotify's folder is not writable", async () => {
  if (process.platform === "win32") return;
  const apps = join(root, "Spotify.app/Contents/Resources/Apps");
  await chmod(apps, 0o555);
  try {
    await expect(patcher.apply(join(root, "b.js"))).rejects.toThrow(/could not update .*xpui\.spa: .*App Management/);
    await expect(patcher.checkWritable()).rejects.toThrow(/could not update .*xpui\.spa: .*App Management/);
  } finally {
    await chmod(apps, 0o755);
  }
  await expect(patcher.checkWritable()).resolves.toBeUndefined();
});

test("restore returns index.html to the original and removes the injected script", async () => {
  expect(await patcher.restore()).toBe(true);
  expect(await index()).toBe(INDEX);
  expect((await patcher.patchState()).patchedHash).toBeNull();
  await expect(readEntry(spa, "lyrics-translator.js")).rejects.toThrow(/not found/);
  expect(await patcher.restore()).toBe(false);
});

test("patcher works with Linux/Windows Apps/xpui.spa layout and hash version fallback", async () => {
  const appDir = join(root, "SpotifyDesktop");
  const apps = join(appDir, "Apps");
  await mkdir(apps, { recursive: true });
  const desktopSpa = join(apps, "xpui.spa");
  await writeFile(desktopSpa, createZipArchive({ "index.html": INDEX, "xpui-snapshot.js": "void 0;" }));

  const winPatcher = createPatcher({ app: appDir, dataDir: join(root, "data-win"), platform: "win32" });
  expect(winPatcher.spa).toBe(desktopSpa);
  const { version, hash } = await winPatcher.apply(join(root, "b.js"));
  expect(version).toMatch(/^spa-[0-9a-f]{12}$/);
  expect((await winPatcher.patchState()).patchedHash).toBe(hash);
  expect(await winPatcher.restore()).toBe(true);
});

test("formatPatchError tailors permission guidance per platform", () => {
  const err = Object.assign(new Error("permission denied"), { code: "EPERM" });
  expect(formatPatchError("/Applications/Spotify.app/Contents/Resources/Apps/xpui.spa", err, "darwin", "/opt/bun").message).toContain(
    "App Management",
  );
  expect(formatPatchError("C:\\Users\\u\\AppData\\Roaming\\Spotify\\Apps\\xpui.spa", err, "win32").message).toContain("Microsoft Store");
  expect(formatPatchError("/usr/share/spotify/Apps/xpui.spa", err, "linux").message).toContain("sudo chmod a+wr");
});

test("zip helpers preserve untouched entries, update and delete entries, and reject corrupt data", () => {
  const archive = createZipArchive({ "a.txt": "alpha".repeat(100), "b.txt": "beta" });
  const updated = updateZipEntries(archive, { "b.txt": "BETA", "c.txt": "gamma" });
  expect(readZipEntryText(updated, "a.txt")).toBe("alpha".repeat(100));
  expect(readZipEntryText(updated, "b.txt")).toBe("BETA");
  expect(readZipEntryText(updated, "c.txt")).toBe("gamma");

  const deleted = updateZipEntries(updated, { "c.txt": null });
  expect(() => readZipEntryText(deleted, "c.txt")).toThrow(/not found/);
  expect(() => readZipEntryText(new Uint8Array([1, 2, 3]), "a.txt")).toThrow(/invalid zip/);
});
