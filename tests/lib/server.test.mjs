import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";

import { afterEach, describe, expect, it, vi } from "vitest";

import { createCanvasServer, resolveServedFilePath } from "../../extensions/canvas/lib/server.mjs";

describe("canvas server", () => {
  const servers = [];

  afterEach(async () => {
    await Promise.all(servers.map((server) => server.stop()));
    servers.length = 0;
  });

  it("resolves served files inside the content directory", () => {
    const contentDir = mkdtempSync(join(tmpdir(), "canvas-server-"));

    expect(resolveServedFilePath(contentDir, "/report.html")).toBe(resolve(contentDir, "report.html"));
    expect(resolveServedFilePath(contentDir, "/")).toBe(resolve(contentDir, "index.html"));
    expect(resolveServedFilePath(contentDir, "/space%20report.html")).toBe(resolve(contentDir, "space report.html"));
  });

  it("rejects traversal outside the content directory", () => {
    const contentDir = mkdtempSync(join(tmpdir(), "canvas-server-"));

    expect(() => resolveServedFilePath(contentDir, "/../secret.html")).toThrow(/escapes content directory/);
    expect(() => resolveServedFilePath(contentDir, "/%2e%2e/secret.html")).toThrow(/escapes content directory/);
    expect(() => resolveServedFilePath(contentDir, "/%2e%2e%2fsecret.html")).toThrow(/escapes content directory/);
    expect(() => resolveServedFilePath(contentDir, "/..%5csecret.html")).toThrow(/escapes content directory/);
  });

  it("starts once on localhost and serves static files with no-store headers", async () => {
    const contentDir = mkdtempSync(join(tmpdir(), "canvas-server-"));
    writeFileSync(join(contentDir, "data.json"), '{"ok":true}');
    writeFileSync(join(contentDir, "raw.bin"), "raw");
    const server = track(createCanvasServer(contentDir, vi.fn()));

    const port = await server.start();
    await expect(server.start()).resolves.toBe(port);
    const response = await fetch(`http://127.0.0.1:${port}/data.json`);

    expect(server.isRunning()).toBe(true);
    expect(server.getPort()).toBe(port);
    expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(response.headers.get("cache-control")).toBe("no-store");
    await expect(response.text()).resolves.toBe('{"ok":true}');
    const rawResponse = await fetch(`http://127.0.0.1:${port}/raw.bin`);
    expect(rawResponse.headers.get("content-type")).toBe("application/octet-stream");
  });

  it("injects the browser bridge into html responses at the safest available location", async () => {
    const contentDir = mkdtempSync(join(tmpdir(), "canvas-server-"));
    writeFileSync(join(contentDir, "body.html"), "<html><body><h1>Body</h1></body></html>");
    writeFileSync(join(contentDir, "html.html"), "<html><head></head><main>Html</main></html>");
    writeFileSync(join(contentDir, "fragment.html"), "<h1>Fragment</h1>");
    const server = track(createCanvasServer(contentDir, vi.fn()));
    const port = await server.start();

    const body = await getText(port, "/body.html");
    const html = await getText(port, "/html.html");
    const fragment = await getText(port, "/fragment.html");

    expect(body).toContain("window.canvas");
    expect(body).toContain("</script>\n</body>");
    expect(html).toContain("</script>\n</html>");
    expect(fragment).toMatch(/<h1>Fragment<\/h1>\s*<script>/);
  });

  it("returns expected HTTP errors for missing, forbidden, invalid, and unreadable requests", async () => {
    const contentDir = mkdtempSync(join(tmpdir(), "canvas-server-"));
    mkdirSync(join(contentDir, "directory.html"));
    const server = track(createCanvasServer(contentDir, vi.fn()));
    const port = await server.start();

    await expect(fetch(`http://127.0.0.1:${port}/missing.html`)).resolves.toMatchObject({ status: 404 });
    await expect(rawGetStatus(port, "/%2e%2e%2fsecret.html")).resolves.toBe(403);
    await expect(fetch(`http://127.0.0.1:${port}/directory.html`)).resolves.toMatchObject({ status: 500 });
    await expect(fetch(`http://127.0.0.1:${port}/_action`, {
      method: "POST",
      body: "{nope",
    })).resolves.toMatchObject({ status: 400 });
  });

  it("forwards valid browser actions to the callback", async () => {
    const contentDir = mkdtempSync(join(tmpdir(), "canvas-server-"));
    const onAction = vi.fn();
    const server = track(createCanvasServer(contentDir, onAction));
    const port = await server.start();
    const action = { action: "approve", data: { value: true }, timestamp: 123 };

    const response = await fetch(`http://127.0.0.1:${port}/_action`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(action),
    });

    expect(response.status).toBe(200);
    await expect(response.text()).resolves.toBe('{"ok":true}');
    expect(onAction).toHaveBeenCalledWith(action);
  });

  it("broadcasts reload and close messages to SSE clients and tolerates stale clients", async () => {
    const contentDir = mkdtempSync(join(tmpdir(), "canvas-server-"));
    const server = track(createCanvasServer(contentDir, vi.fn()));
    const port = await server.start();
    const controller = new AbortController();
    const response = await fetch(`http://127.0.0.1:${port}/_sse`, { signal: controller.signal });
    const reader = response.body.getReader();

    expect(response.status).toBe(200);
    expect(await readSseChunk(reader)).toContain("data: connected");

    server.reload();
    expect(await readSseChunk(reader)).toContain("data: reload");

    server.closeClients();
    expect(await readSseChunk(reader)).toContain("data: close");

    controller.abort();
    await reader.cancel().catch(() => undefined);
    server.reload();
    server.closeClients();
  });

  it("stops cleanly when it was never started", async () => {
    const contentDir = mkdtempSync(join(tmpdir(), "canvas-server-"));
    const server = createCanvasServer(contentDir, vi.fn());

    await expect(server.stop()).resolves.toBeUndefined();
    expect(server.getPort()).toBeNull();
    expect(server.isRunning()).toBe(false);
  });

  function track(server) {
    servers.push(server);
    return server;
  }
});

async function getText(port, path) {
  const response = await fetch(`http://127.0.0.1:${port}${path}`);
  expect(response.status).toBe(200);
  return response.text();
}

async function readSseChunk(reader) {
  const { value } = await reader.read();
  return new TextDecoder().decode(value);
}

function rawGetStatus(port, path) {
  return new Promise((resolveStatus, reject) => {
    const req = request({ host: "127.0.0.1", port, path }, (res) => {
      res.resume();
      res.on("end", () => resolveStatus(res.statusCode));
    });
    req.on("error", reject);
    req.end();
  });
}
