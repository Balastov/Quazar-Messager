import { afterEach, describe, expect, it, vi } from "vitest";
import { BUILT_IN_DOWNLOADS, DESKTOP_INSTALLERS, androidFeedVersion, publishedDownloads, detectDownloadOS, downloadPreference, parseDownloadPreference } from "../desktopDownloads";

describe("desktop download platform", () => {
  it.each([
    [{ userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)", platform: "Win32" }, "windows"],
    [{ userAgent: "reduced", userAgentData: { platform: "Windows", mobile: false } }, "windows"],
    [{ userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", platform: "MacIntel" }, "mac"],
    [{ userAgent: "reduced", userAgentData: { platform: "macOS", mobile: false } }, "mac"],
    [{ userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", platform: "MacIntel", maxTouchPoints: 5 }, "mobile"],
    [{ userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18)", platform: "iPhone" }, "mobile"],
    [{ userAgent: "Mozilla/5.0 (Linux; Android 14)", platform: "Linux armv8l" }, "android"],
    [{ userAgent: "reduced", userAgentData: { platform: "Android", mobile: false } }, "android"],
    [{ userAgent: "Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X)", platform: "iPad" }, "mobile"],
    [{ userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)", platform: "Win32", maxTouchPoints: 10 }, "windows"],
    [{ userAgent: "Mozilla/5.0 (X11; Linux x86_64)", platform: "Linux x86_64" }, "other"],
    [{ userAgent: "unknown", userAgentData: { platform: "Windows", mobile: true } }, "mobile"],
  ] as const)("distinguishes desktop computers from phones and tablets", (browser, expected) => {
    expect(detectDownloadOS(browser)).toBe(expected);
  });
  it("uses published anonymous installer links and keeps both Mac architectures available", () => {
    expect(DESKTOP_INSTALLERS.windows.url).toMatch(/\/releases\/download\/desktop-v[^/]+\/Quazar-[^/]+-win-x64\.exe$/);
    expect(DESKTOP_INSTALLERS.macArm.url).toMatch(/-mac-arm64\.dmg$/);
    expect(DESKTOP_INSTALLERS.macIntel.url).toMatch(/-mac-x64\.dmg$/);
  });
});

describe("desktop download prompt preference", () => {
  it("distinguishes postponing, declining and accepting", () => {
    const now = 1_000_000, day = 86_400_000;
    expect(downloadPreference("later", false, now)).toEqual({ never: false, nextAt: now + 7 * day });
    expect(downloadPreference("no", false, now)).toEqual({ never: false, nextAt: now + 30 * day });
    expect(downloadPreference("yes", false, now).never).toBe(true);
    expect(downloadPreference("later", true, now).never).toBe(true);
    expect(downloadPreference("no", true, now).never).toBe(true);
  });
  it("ignores corrupted or incompatible browser storage", () => {
    for (const value of [null, "invalid", "null", "[]", '{"never":"true","nextAt":0}', '{"never":true,"nextAt":-1}']) {
      expect(parseDownloadPreference(value)).toBeNull();
    }
    expect(parseDownloadPreference('{"never":true,"nextAt":123}')).toEqual({ never: true, nextAt: 123 });
  });
});

describe("publishedDownloads", () => {
  afterEach(() => vi.unstubAllGlobals());
  const serve = (feeds: Record<string, string>) => vi.stubGlobal("fetch", vi.fn(async (url: string) =>
    url in feeds ? new Response(feeds[url]) : new Response("", { status: 404 })));

  it("builds same-origin links from the published versions", async () => {
    serve({ "/desktop-updates/win-x64/latest.yml": "version: 4.0.0\n", "/desktop-updates/mac-arm64/latest-mac.yml": "version: 4.0.1\n",
      "/desktop-updates/mac-x64/latest-mac.yml": "version: 4.0.1\n", "/desktop-updates/android/latest.json": '{"version":"3.9.0"}' });
    const result = await publishedDownloads(new AbortController().signal);
    expect(result.installers.windows.url).toBe("/desktop-updates/win-x64/Quazar-4.0.0-win-x64.exe");
    expect(result.installers.macArm.url).toBe("/desktop-updates/mac-arm64/Quazar-4.0.1-mac-arm64.dmg");
    expect(result.installers.macIntel.url).toBe("/desktop-updates/mac-x64/Quazar-4.0.1-mac-x64.dmg");
    expect(result.android).toEqual({ version: "3.9.0" });
  });

  it("keeps the built-in links for channels that are missing, broken or half-published", async () => {
    serve({ "/desktop-updates/mac-arm64/latest-mac.yml": "version: 4.0.1\n", "/desktop-updates/mac-x64/latest-mac.yml": "version: 4.0.0\n",
      "/desktop-updates/android/latest.json": "<html>" });
    expect(await publishedDownloads(new AbortController().signal)).toEqual(BUILT_IN_DOWNLOADS);
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("offline"); }));
    expect(await publishedDownloads(new AbortController().signal)).toEqual(BUILT_IN_DOWNLOADS);
  });

  it("accepts only a plain version from the Android feed", () => {
    expect(androidFeedVersion({ version: "3.2.0", url: "https://evil.example/x.apk" })).toBe("3.2.0");
    for (const value of [null, {}, { version: "3.2.0-beta" }, { version: "../x" }, { version: 3 }]) expect(androidFeedVersion(value)).toBeNull();
  });
});
