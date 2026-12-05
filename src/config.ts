import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

type Env = Record<string, string | undefined>;

export function defaultDataDir(platform: NodeJS.Platform = process.platform, env: Env = process.env, home = homedir()) {
  if (platform === "darwin") return join(home, "Library/Application Support/spotify-lyrics-translator");
  if (platform === "win32") return join(env.LOCALAPPDATA || join(home, "AppData/Local"), "spotify-lyrics-translator");
  return join(env.XDG_DATA_HOME || join(home, ".local/share"), "spotify-lyrics-translator");
}

function flatpakSpotifyDirs(base: string) {
  try {
    return readdirSync(base).map((arch) => join(base, arch, "stable/active/files/extra/share/spotify"));
  } catch {
    return [];
  }
}

export function spotifyAppCandidates(platform: NodeJS.Platform = process.platform, env: Env = process.env, home = homedir()) {
  if (platform === "darwin") return ["/Applications/Spotify.app", join(home, "Applications/Spotify.app")];
  if (platform === "win32") {
    return [
      join(env.APPDATA || join(home, "AppData/Roaming"), "Spotify"),
      join(env.LOCALAPPDATA || join(home, "AppData/Local"), "Spotify"),
    ];
  }
  return [
    "/usr/share/spotify",
    "/opt/spotify",
    ...flatpakSpotifyDirs(join(home, ".local/share/flatpak/app/com.spotify.Client")),
    ...flatpakSpotifyDirs("/var/lib/flatpak/app/com.spotify.Client"),
  ];
}

export function resolveSpaPath(app: string, platform: NodeJS.Platform = process.platform) {
  if (/\.spa$/i.test(app)) return app;
  if (/\.app$/i.test(app)) return join(app, "Contents/Resources/Apps/xpui.spa");
  if (existsSync(join(app, "Contents/Resources/Apps/xpui.spa"))) return join(app, "Contents/Resources/Apps/xpui.spa");
  if (existsSync(join(app, "xpui.spa"))) return join(app, "xpui.spa");
  if (existsSync(join(app, "Apps/xpui.spa"))) return join(app, "Apps/xpui.spa");
  return platform === "darwin" ? join(app, "Contents/Resources/Apps/xpui.spa") : join(app, "Apps/xpui.spa");
}

export function defaultSpotifyApp(platform: NodeJS.Platform = process.platform, env: Env = process.env, home = homedir()) {
  const candidates = spotifyAppCandidates(platform, env, home);
  return candidates.find((candidate) => existsSync(resolveSpaPath(candidate, platform))) ?? candidates[0];
}

export const ROOT = join(import.meta.dir, "..");
export const APP = process.env.SPOTIFY_APP || defaultSpotifyApp();
export const DATA_DIR = process.env.SLT_DATA_DIR || defaultDataDir();
export const PORT = Number(process.env.SLT_PORT || 47831);
export const SPOTIFY_ORIGIN = "https://xpui.app.spotify.com";
export const LOG_FILE = join(DATA_DIR, "daemon.log");
export const STATE_FILE = join(DATA_DIR, "daemon-state.json");
export const EXTENSION = join(ROOT, "extension/lyrics-translator.js");
export const DEV_LOADER = join(ROOT, "extension/dev-loader.js");
export const ENV_FILE = process.env.SLT_ENV_FILE || join(ROOT, ".env");
export const DEV = process.env.SLT_DEV === "1";
export const AUTO_UPDATE = process.env.SLT_AUTO_UPDATE !== "0";
export const LAUNCHD_LABEL = "local.spotify-lyrics-translator";
export const SYSTEMD_UNIT = "spotify-lyrics-translator.service";
export const WINDOWS_TASK = "SpotifyLyricsTranslator";
