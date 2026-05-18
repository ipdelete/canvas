import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

import { afterEach, describe, expect, it, vi } from "vitest";

import { checkAndApplyCanvasUpdate } from "../../extensions/canvas/lib/update-check.mjs";

describe("canvas update check", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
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

  it("skips update when install metadata is missing", async () => {
    const extensionDir = mkdtempSync(join(tmpdir(), "canvas-update-"));
    mkdirSync(extensionDir, { recursive: true });

    await expect(checkAndApplyCanvasUpdate(extensionDir)).resolves.toEqual({
      status: "skipped",
      message: "canvas: auto-update skipped; install metadata missing. Reinstall from ipdelete/canvas to enable self-updates.",
    });
  });
});
