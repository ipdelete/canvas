import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

import { afterEach, describe, expect, it, vi } from "vitest";

import { checkAndApplyCanvasUpdate } from "../../extensions/canvas/lib/update-check.mjs";

describe("canvas update check", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  it("skips update when auto-update is disabled", async () => {
    const extensionDir = createExtensionDir({
      installedCommit: "0123456789abcdef0123456789abcdef01234567",
    });
    vi.stubEnv("CANVAS_DISABLE_AUTO_UPDATE", "yes");
    vi.stubGlobal("fetch", vi.fn());

    await expect(checkAndApplyCanvasUpdate(extensionDir)).resolves.toEqual({
      status: "skipped",
      message: "canvas: auto-update skipped because CANVAS_DISABLE_AUTO_UPDATE is set.",
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("refuses update metadata that points at another repository", async () => {
    const extensionDir = mkdtempSync(join(tmpdir(), "canvas-update-"));
    writeFileSync(join(extensionDir, ".canvas-install.json"), JSON.stringify({
      schemaVersion: 1,
      repo: "attacker/canvas",
      branch: "main",
      installedCommit: "0123456789abcdef0123456789abcdef01234567",
      installScope: "user",
    }));
    vi.stubGlobal("fetch", vi.fn());

    await expect(checkAndApplyCanvasUpdate(extensionDir)).resolves.toEqual({
      status: "failed",
      message: "canvas: auto-update refused unexpected source repository 'attacker/canvas'. Reinstall from ipdelete/canvas.",
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("skips update when metadata is from a newer schema", async () => {
    const extensionDir = createExtensionDir({
      schemaVersion: 99,
      installedCommit: "0123456789abcdef0123456789abcdef01234567",
    });
    vi.stubGlobal("fetch", vi.fn());

    await expect(checkAndApplyCanvasUpdate(extensionDir)).resolves.toEqual({
      status: "skipped",
      message: "canvas: auto-update skipped; install metadata schema is newer than this extension understands.",
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("skips update when installed commit is unknown", async () => {
    const extensionDir = createExtensionDir({ installedCommit: "unknown" });
    vi.stubGlobal("fetch", vi.fn());

    await expect(checkAndApplyCanvasUpdate(extensionDir)).resolves.toEqual({
      status: "skipped",
      message: "canvas: auto-update skipped; installed commit is unknown. Reinstall from ipdelete/canvas to refresh metadata.",
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("skips update when install metadata is missing", async () => {
    const extensionDir = mkdtempSync(join(tmpdir(), "canvas-update-"));
    mkdirSync(extensionDir, { recursive: true });

    await expect(checkAndApplyCanvasUpdate(extensionDir)).resolves.toEqual({
      status: "skipped",
      message: "canvas: auto-update skipped; install metadata missing. Reinstall from ipdelete/canvas to enable self-updates.",
    });
  });

  it("reports current when the installed commit matches the latest branch commit", async () => {
    const installedCommit = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const extensionDir = createExtensionDir({ installedCommit });
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({ object: { sha: installedCommit } })));

    await expect(checkAndApplyCanvasUpdate(extensionDir)).resolves.toEqual({
      status: "current",
      message: "canvas: up to date at aaaaaaa",
    });
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("fails when GitHub does not return a latest commit SHA", async () => {
    const extensionDir = createExtensionDir({
      installedCommit: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    });
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({ object: {} })));

    await expect(checkAndApplyCanvasUpdate(extensionDir)).resolves.toEqual({
      status: "failed",
      message: "canvas: auto-update failed: GitHub response did not include a commit SHA",
    });
  });

  it("fails when GitHub returns a non-ok response", async () => {
    const extensionDir = createExtensionDir({
      installedCommit: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    });
    vi.stubGlobal("fetch", vi.fn(async () => new Response("nope", {
      status: 503,
      statusText: "Service Unavailable",
    })));

    await expect(checkAndApplyCanvasUpdate(extensionDir)).resolves.toEqual({
      status: "failed",
      message: "canvas: auto-update failed: GitHub returned 503 Service Unavailable",
    });
  });

  it("skips update when another process already holds the update lock", async () => {
    const extensionDir = createExtensionDir({
      installedCommit: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    });
    writeFileSync(join(extensionDir, ".canvas-update.lock"), "busy");
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({
      object: { sha: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" },
    })));

    await expect(checkAndApplyCanvasUpdate(extensionDir)).resolves.toEqual({
      status: "skipped",
      message: "canvas: auto-update skipped; another Canvas update is already running.",
    });
  });

  it("fails when the update lock cannot be created", async () => {
    const extensionDir = createExtensionDir({
      installedCommit: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    });
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({
      object: { sha: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" },
    })));

    chmodSync(extensionDir, 0o500);
    try {
      await expect(checkAndApplyCanvasUpdate(extensionDir)).resolves.toMatchObject({
        status: "failed",
        message: expect.stringMatching(/canvas: auto-update failed:/),
      });
    } finally {
      chmodSync(extensionDir, 0o700);
    }
  });

  it("applies a manifest update atomically, removes stale managed files, and refreshes metadata", async () => {
    const installedCommit = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const latestCommit = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    const extensionDir = createExtensionDir({ installedCommit, installScope: "repo" });
    writeFileSync(join(extensionDir, "extension.mjs"), "old extension");
    mkdirSync(join(extensionDir, "tools"), { recursive: true });
    writeFileSync(join(extensionDir, "tools", "canvas-tools.mjs"), "old tools");
    mkdirSync(join(extensionDir, "lib"), { recursive: true });
    writeFileSync(join(extensionDir, "lib", "server.mjs"), "old server");
    writeFileSync(join(extensionDir, "lib", "stale.mjs"), "stale");
    writeFileSync(join(extensionDir, "canvas-manifest.json"), JSON.stringify({
      schemaVersion: 1,
      files: [
        { path: "extension.mjs", sha256: "old" },
        { path: "tools/canvas-tools.mjs", sha256: "old" },
        { path: "lib/server.mjs", sha256: "old" },
        { path: "lib/stale.mjs", sha256: "old" },
      ],
    }));

    const files = {
      "extension.mjs": "new extension",
      "tools/canvas-tools.mjs": "new tools",
      "lib/server.mjs": "new server",
    };
    const manifest = manifestFor(files);
    vi.stubGlobal("fetch", vi.fn(async (url) => responseForUpdate(url, latestCommit, manifest, files)));

    await expect(checkAndApplyCanvasUpdate(extensionDir)).resolves.toMatchObject({
      status: "updated",
      oldCommit: installedCommit,
      newCommit: latestCommit,
      message: "canvas: updated from aaaaaaa to bbbbbbb.",
    });

    expect(readFileSync(join(extensionDir, "extension.mjs"), "utf8")).toBe("new extension");
    expect(readFileSync(join(extensionDir, "tools", "canvas-tools.mjs"), "utf8")).toBe("new tools");
    expect(readFileSync(join(extensionDir, "lib", "server.mjs"), "utf8")).toBe("new server");
    expect(existsSync(join(extensionDir, "lib", "stale.mjs"))).toBe(false);
    expect(existsSync(join(extensionDir, ".canvas-update.lock"))).toBe(false);
    expect(readdirSync(extensionDir).some((entry) => entry.startsWith(".canvas-update-"))).toBe(false);
    expect(JSON.parse(readFileSync(join(extensionDir, ".canvas-install.json"), "utf8"))).toMatchObject({
      schemaVersion: 1,
      repo: "ipdelete/canvas",
      branch: "main",
      installedCommit: latestCommit,
      installScope: "repo",
    });
  });

  it("uses default metadata fields when applying updates from older metadata", async () => {
    const installedCommit = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const latestCommit = "cccccccccccccccccccccccccccccccccccccccc";
    const extensionDir = mkdtempSync(join(tmpdir(), "canvas-update-"));
    writeFileSync(join(extensionDir, ".canvas-install.json"), JSON.stringify({ installedCommit }));
    const files = {
      "extension.mjs": "extension",
      "tools/canvas-tools.mjs": "tools",
      "lib/server.mjs": "server",
    };
    const manifest = manifestFor(files);
    vi.stubGlobal("fetch", vi.fn(async (url) => responseForUpdate(url, latestCommit, manifest, files)));

    await expect(checkAndApplyCanvasUpdate(extensionDir)).resolves.toMatchObject({ status: "updated" });

    expect(JSON.parse(readFileSync(join(extensionDir, ".canvas-install.json"), "utf8"))).toMatchObject({
      repo: "ipdelete/canvas",
      branch: "main",
      installScope: "unknown",
      installedCommit: latestCommit,
    });
  });

  it("uses unknown in update messages for malformed non-string installed commits", async () => {
    const latestCommit = "dddddddddddddddddddddddddddddddddddddddd";
    const extensionDir = createExtensionDir({ installedCommit: 12345 });
    const files = {
      "extension.mjs": "extension",
      "tools/canvas-tools.mjs": "tools",
      "lib/server.mjs": "server",
    };
    const manifest = manifestFor(files);
    vi.stubGlobal("fetch", vi.fn(async (url) => responseForUpdate(url, latestCommit, manifest, files)));

    await expect(checkAndApplyCanvasUpdate(extensionDir)).resolves.toMatchObject({
      status: "updated",
      oldCommit: 12345,
      newCommit: latestCommit,
      message: "canvas: updated from unknown to ddddddd.",
    });
  });

  it.each([
    ["unsupported schema", { schemaVersion: 2, files: [] }, /unsupported schema/],
    ["invalid file entry", { schemaVersion: 1, files: [{ path: 123, sha256: "hash" }] }, /invalid file entry/],
    ["unsafe data path", {
      schemaVersion: 1,
      files: [
        { path: "extension.mjs", sha256: "hash" },
        { path: "tools/canvas-tools.mjs", sha256: "hash" },
        { path: "lib/server.mjs", sha256: "hash" },
        { path: "data/content.html", sha256: "hash" },
      ],
    }, /unsafe path/],
    ["missing required file", {
      schemaVersion: 1,
      files: [
        { path: "extension.mjs", sha256: "hash" },
        { path: "tools/canvas-tools.mjs", sha256: "hash" },
      ],
    }, /missing required file: lib\/server\.mjs/],
  ])("fails on invalid remote manifests: %s", async (name, manifest, message) => {
    const extensionDir = createExtensionDir({
      installedCommit: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    });
    const latestCommit = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    vi.stubGlobal("fetch", vi.fn(async (url) => {
      if (String(url).includes("/git/ref/heads/")) {
        return jsonResponse({ object: { sha: latestCommit } });
      }
      return bufferResponse(JSON.stringify(manifest));
    }));

    await expect(checkAndApplyCanvasUpdate(extensionDir)).resolves.toMatchObject({
      status: "failed",
      message: expect.stringMatching(message),
    });
  });

  it("aborts and cleans staging artifacts when a downloaded file hash does not match", async () => {
    const extensionDir = createExtensionDir({
      installedCommit: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    });
    writeFileSync(join(extensionDir, "extension.mjs"), "still old");
    const latestCommit = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    const files = {
      "extension.mjs": "new extension",
      "tools/canvas-tools.mjs": "new tools",
      "lib/server.mjs": "new server",
    };
    const manifest = manifestFor(files);
    manifest.files[0].sha256 = "bad";
    vi.stubGlobal("fetch", vi.fn(async (url) => responseForUpdate(url, latestCommit, manifest, files)));

    await expect(checkAndApplyCanvasUpdate(extensionDir)).resolves.toEqual({
      status: "failed",
      message: "canvas: auto-update failed: Hash mismatch for extension.mjs",
    });
    expect(readFileSync(join(extensionDir, "extension.mjs"), "utf8")).toBe("still old");
    expect(existsSync(join(extensionDir, ".canvas-update.lock"))).toBe(false);
    expect(readdirSync(extensionDir).some((entry) => entry.startsWith(".canvas-update-"))).toBe(false);
  });
});

function createExtensionDir(metadata) {
  const extensionDir = mkdtempSync(join(tmpdir(), "canvas-update-"));
  mkdirSync(extensionDir, { recursive: true });
  writeFileSync(join(extensionDir, ".canvas-install.json"), JSON.stringify({
    schemaVersion: 1,
    repo: "ipdelete/canvas",
    branch: "main",
    installScope: "user",
    ...metadata,
  }));
  return extensionDir;
}

function manifestFor(files) {
  return {
    schemaVersion: 1,
    files: Object.entries(files).map(([path, content]) => ({
      path,
      sha256: createHash("sha256").update(content).digest("hex"),
    })),
  };
}

function responseForUpdate(url, latestCommit, manifest, files) {
  const textUrl = String(url);
  if (textUrl.includes("/git/ref/heads/")) {
    return jsonResponse({ object: { sha: latestCommit } });
  }
  if (textUrl.endsWith("/canvas-manifest.json")) {
    return bufferResponse(JSON.stringify(manifest));
  }
  const [, relativePath] = textUrl.split("/extensions/canvas/");
  return bufferResponse(files[decodeURIComponent(relativePath)]);
}

function jsonResponse(value) {
  return new Response(JSON.stringify(value), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

function bufferResponse(value) {
  return new Response(Buffer.from(value), { status: 200 });
}
