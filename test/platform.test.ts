import { expect, test } from "bun:test";
import { join } from "node:path";
import { renderLaunchdPlist, renderSystemdUnit, renderWindowsVbs } from "../src/cli";
import { defaultDataDir, resolveSpaPath, spotifyAppCandidates } from "../src/config";

test("defaultDataDir resolves OS-standard directories", () => {
  expect(defaultDataDir("darwin", {}, "/Users/tester")).toBe("/Users/tester/Library/Application Support/spotify-lyrics-translator");
  expect(defaultDataDir("win32", { LOCALAPPDATA: "C:/Users/tester/AppData/Local" }, "C:/Users/tester")).toBe(
    join("C:/Users/tester/AppData/Local", "spotify-lyrics-translator"),
  );
  expect(defaultDataDir("linux", { XDG_DATA_HOME: "/home/tester/.data" }, "/home/tester")).toBe(
    "/home/tester/.data/spotify-lyrics-translator",
  );
  expect(defaultDataDir("linux", {}, "/home/tester")).toBe("/home/tester/.local/share/spotify-lyrics-translator");
});

test("spotifyAppCandidates and resolveSpaPath handle macOS, Windows, and Linux paths", () => {
  expect(spotifyAppCandidates("darwin", {}, "/Users/tester")[0]).toBe("/Applications/Spotify.app");
  expect(spotifyAppCandidates("win32", { APPDATA: "C:/Users/tester/AppData/Roaming" }, "C:/Users/tester")[0]).toBe(
    join("C:/Users/tester/AppData/Roaming", "Spotify"),
  );
  expect(spotifyAppCandidates("linux", {}, "/home/tester")).toContain("/usr/share/spotify");
  expect(spotifyAppCandidates("linux", {}, "/home/tester")).toContain("/opt/spotify");

  expect(resolveSpaPath("/Applications/Spotify.app", "darwin")).toBe("/Applications/Spotify.app/Contents/Resources/Apps/xpui.spa");
  expect(resolveSpaPath("/usr/share/spotify", "linux")).toBe("/usr/share/spotify/Apps/xpui.spa");
  expect(resolveSpaPath("C:/Users/tester/AppData/Roaming/Spotify", "win32")).toBe(
    join("C:/Users/tester/AppData/Roaming/Spotify", "Apps/xpui.spa"),
  );
  expect(resolveSpaPath("/custom/xpui.spa", "linux")).toBe("/custom/xpui.spa");
});

test("service template renderers produce valid launchd, systemd, and Windows VBS configs", () => {
  const plist = renderLaunchdPlist("/opt/homebrew/bin/bun", "/path/with & <tag>", "/tmp/daemon.log");
  expect(plist).toContain("<string>/path/with &amp; &lt;tag&gt;</string>");
  expect(plist).toContain("<key>PATH</key>");
  expect(plist).toContain("<key>KeepAlive</key><true/>");

  const unit = renderSystemdUnit("/usr/bin/bun", "/home/u/app%1", "/home/u/log%1.log");
  expect(unit).toContain("WorkingDirectory=/home/u/app%%1");
  expect(unit).toContain('ExecStart="/usr/bin/bun" "/home/u/app%%1/src/daemon.ts"');
  expect(unit).toContain("Restart=always");
  expect(unit).toContain("StandardOutput=append:/home/u/log%%1.log");

  const vbs = renderWindowsVbs("C:\\Users\\u\\.bun\\bin\\bun.exe", "C:\\Users\\u\\Spotify-Lyrics-Translator");
  expect(vbs).toContain('env("SLT_LOG_TO_FILE") = "1"');
  expect(vbs).toContain('shell.CurrentDirectory = "C:\\Users\\u\\Spotify-Lyrics-Translator"');
  expect(vbs).toContain('C:\\Users\\u\\Spotify-Lyrics-Translator\\src\\daemon.ts');
  expect(() => renderWindowsVbs("bun.exe", "C:\\bad\npath")).toThrow(/line breaks/);
});
