import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

import { describe, expect, it, vi } from "vitest";

const execFileMock = vi.hoisted(() => vi.fn((command, args, callback) => callback?.()));

vi.mock("node:child_process", () => ({ execFile: execFileMock }));

import { createCanvasTools, validateCanvasName } from "../../extensions/canvas/tools/canvas-tools.mjs";

describe("canvas tools", () => {
  it("accepts only safe kebab-case canvas names", () => {
    expect(validateCanvasName("daily-report")).toBeNull();
    expect(validateCanvasName("pr-dashboard-2")).toBeNull();
    expect(validateCanvasName("a")).toBeNull();
    expect(validateCanvasName("a".repeat(64))).toBeNull();
    expect(validateCanvasName("../escape")).toMatch(/kebab-case/);
    expect(validateCanvasName("bad/name")).toMatch(/kebab-case/);
    expect(validateCanvasName("bad name")).toMatch(/kebab-case/);
    expect(validateCanvasName("-bad")).toMatch(/kebab-case/);
    expect(validateCanvasName("bad-")).toMatch(/kebab-case/);
    expect(validateCanvasName("A-bad")).toMatch(/kebab-case/);
    expect(validateCanvasName("a".repeat(65))).toMatch(/kebab-case/);
    expect(validateCanvasName(null)).toMatch(/kebab-case/);
  });

  it("rejects unsafe canvas names before writing content", async () => {
    const contentDir = mkdtempSync(join(tmpdir(), "canvas-tools-"));
    const tools = createCanvasTools(contentDir, createServerStub(), vi.fn());
    const show = getTool(tools, "canvas_show");

    const result = await show.handler({ name: "../escape", html: "<h1>nope</h1>", open_browser: false });

    expect(result).toMatch(/^Error: Canvas name/);
  });

  it("requires either inline html or an html file", async () => {
    const contentDir = mkdtempSync(join(tmpdir(), "canvas-tools-"));
    const tools = createCanvasTools(contentDir, createServerStub(), vi.fn());
    const show = getTool(tools, "canvas_show");

    await expect(show.handler({ name: "empty-canvas", open_browser: false }))
      .resolves.toBe("Error: either 'html' or 'file' must be provided.");
  });

  it("writes safe canvas fragments, starts the server once, opens the browser by default, and tracks state", async () => {
    const contentDir = mkdtempSync(join(tmpdir(), "canvas-tools-"));
    const server = createServerStub();
    const tools = createCanvasTools(contentDir, server, vi.fn());
    const show = getTool(tools, "canvas_show");
    const list = getTool(tools, "canvas_list");

    await expect(show.handler({ name: "daily-report", html: "<h1>Hello</h1>" }))
      .resolves.toMatch(/Canvas \*\*daily-report\*\* is live .*opened in Edge/);

    const written = readFileSync(join(contentDir, "daily-report.html"), "utf8");
    expect(written).toContain("<title>daily-report</title>");
    expect(written).toContain("<h1>Hello</h1>");
    await expect(list.handler({})).resolves.toContain("daily-report");
    expect(server.start).toHaveBeenCalledOnce();
    expectBrowserOpened("http://127.0.0.1:43210/daily-report.html");
  });

  it("uses an already-running server port without starting again", async () => {
    const contentDir = mkdtempSync(join(tmpdir(), "canvas-tools-"));
    const server = createServerStub({ port: 45678 });
    const tools = createCanvasTools(contentDir, server, vi.fn());
    const show = getTool(tools, "canvas_show");

    await expect(show.handler({ name: "already-live", html: "<p>ok</p>", open_browser: false }))
      .resolves.toContain("http://127.0.0.1:45678/already-live.html");
    expect(server.start).not.toHaveBeenCalled();
  });

  it("creates the content directory lazily when writing the first canvas", async () => {
    const contentDir = join(tmpdir(), `canvas-tools-lazy-${Date.now()}-${Math.random()}`);
    const tools = createCanvasTools(contentDir, createServerStub(), vi.fn());
    const show = getTool(tools, "canvas_show");

    await expect(show.handler({ name: "lazy-dir", html: "<p>created</p>", open_browser: false }))
      .resolves.toMatch(/Canvas \*\*lazy-dir\*\* is live/);
    expect(readFileSync(join(contentDir, "lazy-dir.html"), "utf8")).toContain("created");
  });

  it("injects titles into complete documents that do not already have one", async () => {
    const contentDir = mkdtempSync(join(tmpdir(), "canvas-tools-"));
    const tools = createCanvasTools(contentDir, createServerStub(), vi.fn());
    const show = getTool(tools, "canvas_show");

    await show.handler({
      name: "full-doc",
      title: "Full Document",
      html: "<!doctype html><html><head></head><body>ok</body></html>",
      open_browser: false,
    });
    await show.handler({
      name: "titled-doc",
      title: "Ignored",
      html: "<html><head><title>Keep Me</title></head><body>ok</body></html>",
      open_browser: false,
    });

    expect(readFileSync(join(contentDir, "full-doc.html"), "utf8")).toContain("<title>Full Document</title>");
    expect(readFileSync(join(contentDir, "titled-doc.html"), "utf8")).toContain("<title>Keep Me</title>");
    expect(readFileSync(join(contentDir, "titled-doc.html"), "utf8")).not.toContain("Ignored");
  });

  it("requires file inputs to be absolute HTML files", async () => {
    const contentDir = mkdtempSync(join(tmpdir(), "canvas-tools-"));
    const tools = createCanvasTools(contentDir, createServerStub(), vi.fn());
    const show = getTool(tools, "canvas_show");
    const directoryPath = join(contentDir, "not-a-file.html");
    const htmlPath = join(contentDir, "source.html");
    const htmPath = join(contentDir, "source.htm");
    const textPath = join(contentDir, "source.txt");
    mkdirSync(directoryPath);
    writeFileSync(htmlPath, "<html><body>ok</body></html>");
    writeFileSync(htmPath, "<html><body>also ok</body></html>");
    writeFileSync(textPath, "not html");

    await expect(show.handler({ name: "from-relative", file: "source.html", open_browser: false }))
      .resolves.toMatch(/file path must be absolute/);
    await expect(show.handler({ name: "from-missing", file: join(contentDir, "missing.html"), open_browser: false }))
      .resolves.toMatch(/file not found/);
    await expect(show.handler({ name: "from-directory", file: directoryPath, open_browser: false }))
      .resolves.toMatch(/not a regular file/);
    await expect(show.handler({ name: "from-text", file: textPath, open_browser: false }))
      .resolves.toMatch(/file must be an HTML file/);
    await expect(show.handler({ name: "from-html", file: htmlPath, open_browser: false }))
      .resolves.toMatch(/Canvas \*\*from-html\*\* is live/);
    await expect(show.handler({ name: "from-htm", file: htmPath, open_browser: false }))
      .resolves.toMatch(/Canvas \*\*from-htm\*\* is live/);
    expect(readFileSync(join(contentDir, "from-htm.html"), "utf8")).toContain("also ok");
  });

  it("updates existing canvases and rejects unknown or invalid updates", async () => {
    const contentDir = mkdtempSync(join(tmpdir(), "canvas-tools-"));
    const server = createServerStub();
    const tools = createCanvasTools(contentDir, server, vi.fn());
    const show = getTool(tools, "canvas_show");
    const update = getTool(tools, "canvas_update");

    await expect(update.handler({ name: "missing", html: "nope" }))
      .resolves.toBe("Error: canvas 'missing' not found. Use canvas_show to create it first.");
    await expect(update.handler({ name: "../bad", html: "nope" }))
      .resolves.toMatch(/^Error: Canvas name/);

    await show.handler({ name: "refresh-me", html: "<h1>Old</h1>", open_browser: false });
    await expect(update.handler({ name: "refresh-me", html: "<h1>New</h1>", title: "Fresh" }))
      .resolves.toBe("Canvas **refresh-me** updated. Browser will auto-reload.");
    await expect(update.handler({
      name: "refresh-me",
      html: "<html><head><title>Done</title></head><body>Full</body></html>",
    })).resolves.toBe("Canvas **refresh-me** updated. Browser will auto-reload.");

    const written = readFileSync(join(contentDir, "refresh-me.html"), "utf8");
    expect(written).toContain("<title>Done</title>");
    expect(written).toContain("Full");
    expect(server.reload).toHaveBeenCalledTimes(2);
  });

  it("closes individual canvases, all canvases, and rejects invalid close requests", async () => {
    const contentDir = mkdtempSync(join(tmpdir(), "canvas-tools-"));
    const server = createServerStub();
    const tools = createCanvasTools(contentDir, server, vi.fn());
    const show = getTool(tools, "canvas_show");
    const close = getTool(tools, "canvas_close");
    const list = getTool(tools, "canvas_list");

    await expect(close.handler({ name: "../bad" })).resolves.toMatch(/^Error: Canvas name/);
    await expect(close.handler({ name: "missing" })).resolves.toBe("Error: canvas 'missing' not found.");

    await show.handler({ name: "one", html: "one", open_browser: false });
    await show.handler({ name: "two", html: "two", open_browser: false });

    await expect(close.handler({ name: "one" })).resolves.toBe("Canvas **one** closed. 1 canvas(es) still active.");
    expect(server.stop).not.toHaveBeenCalled();
    await expect(close.handler({ name: "two" })).resolves.toBe("Canvas **two** closed. Server stopped (no remaining canvases).");
    expect(server.stop).toHaveBeenCalledOnce();
    await expect(list.handler({})).resolves.toBe("No canvases are open.");

    await show.handler({ name: "three", html: "three", open_browser: false });
    await show.handler({ name: "four", html: "four", open_browser: false });
    await expect(close.handler({ name: "all" })).resolves.toBe("Closed 2 canvas(es) and stopped the server.");
    expect(server.closeClients).toHaveBeenCalledTimes(3);
  });

  it("lists a stopped server state when canvases are tracked but the server is down", async () => {
    const contentDir = mkdtempSync(join(tmpdir(), "canvas-tools-"));
    const server = createServerStub({ running: false });
    const tools = createCanvasTools(contentDir, server, vi.fn());
    const show = getTool(tools, "canvas_show");
    const list = getTool(tools, "canvas_list");

    await show.handler({ name: "stale-url", html: "stale", open_browser: false });

    await expect(list.handler({})).resolves.toContain("Server not running");
  });

  it("lists canvas html files on disk via canvas_library", async () => {
    const contentDir = mkdtempSync(join(tmpdir(), "canvas-tools-"));
    writeFileSync(join(contentDir, "repo-browser.html"), "<html></html>");
    writeFileSync(join(contentDir, "scratch.html"), "<html></html>");
    writeFileSync(join(contentDir, "ignore-me.txt"), "not html");

    const tools = createCanvasTools(contentDir, createServerStub(), vi.fn());
    const show = getTool(tools, "canvas_show");
    const library = getTool(tools, "canvas_library");
    await show.handler({ name: "scratch", html: "<h1>open</h1>", open_browser: false });
    const result = await library.handler({});

    expect(result).toContain("repo-browser");
    expect(result).toContain("scratch");
    expect(result).toContain("**scratch** (open)");
    expect(result).not.toContain("ignore-me");
    expect(result).toContain("Open one with: canvas_show name=<name> file=<path>");
  });

  it("reports empty or missing canvas libraries", async () => {
    const missingContentDir = join(tmpdir(), `canvas-tools-missing-${Date.now()}-${Math.random()}`);
    const emptyContentDir = mkdtempSync(join(tmpdir(), "canvas-tools-"));

    await expect(getTool(createCanvasTools(missingContentDir, createServerStub(), vi.fn()), "canvas_library").handler({}))
      .resolves.toBe("No canvases on disk (content directory does not exist).");
    await expect(getTool(createCanvasTools(emptyContentDir, createServerStub(), vi.fn()), "canvas_library").handler({}))
      .resolves.toBe("No canvases on disk.");
  });
});

function createServerStub({ port = 0, running = true } = {}) {
  return {
    start: vi.fn(async () => 43210),
    getPort: vi.fn(() => port),
    reload: vi.fn(),
    closeClients: vi.fn(),
    stop: vi.fn(async () => undefined),
    isRunning: vi.fn(() => running),
  };
}

function expectBrowserOpened(url) {
  const expectedCommand = process.platform === "win32"
    ? "cmd.exe"
    : process.platform === "darwin"
      ? "open"
      : "xdg-open";
  const expectedArgs = process.platform === "win32"
    ? ["/c", "start", "", "msedge", url]
    : process.platform === "darwin"
      ? ["-a", "Microsoft Edge", url]
      : [url];

  expect(execFileMock).toHaveBeenCalledWith(expectedCommand, expectedArgs, expect.any(Function));
}

function getTool(tools, name) {
  const tool = tools.find((candidate) => candidate.name === name);
  if (!tool) throw new Error(`Missing tool: ${name}`);
  return tool;
}
