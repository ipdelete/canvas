import { mkdtempSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";

import { describe, expect, it } from "vitest";

import { resolveServedFilePath } from "../../extensions/canvas/lib/server.mjs";

describe("canvas server", () => {
  it("resolves served files inside the content directory", () => {
    const contentDir = mkdtempSync(join(tmpdir(), "canvas-server-"));

    expect(resolveServedFilePath(contentDir, "/report.html")).toBe(resolve(contentDir, "report.html"));
    expect(resolveServedFilePath(contentDir, "/")).toBe(resolve(contentDir, "index.html"));
  });

  it("rejects traversal outside the content directory", () => {
    const contentDir = mkdtempSync(join(tmpdir(), "canvas-server-"));

    expect(() => resolveServedFilePath(contentDir, "/../secret.html")).toThrow(/escapes content directory/);
    expect(() => resolveServedFilePath(contentDir, "/%2e%2e/secret.html")).toThrow(/escapes content directory/);
    expect(() => resolveServedFilePath(contentDir, "/..%5csecret.html")).toThrow(/escapes content directory/);
  });
});
