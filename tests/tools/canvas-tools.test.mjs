import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

import { describe, expect, it, vi } from "vitest";

import { createCanvasTools, validateCanvasName } from "../../extensions/canvas/tools/canvas-tools.mjs";

describe("canvas tools", () => {
  it("accepts only safe kebab-case canvas names", () => {
    expect(validateCanvasName("daily-report")).toBeNull();
    expect(validateCanvasName("pr-dashboard-2")).toBeNull();
    expect(validateCanvasName("../escape")).toMatch(/kebab-case/);
    expect(validateCanvasName("bad/name")).toMatch(/kebab-case/);
    expect(validateCanvasName("bad name")).toMatch(/kebab-case/);
    expect(validateCanvasName("-bad")).toMatch(/kebab-case/);
  });

  it("rejects unsafe canvas names before writing content", async () => {
    const contentDir = mkdtempSync(join(tmpdir(), "canvas-tools-"));
    const tools = createCanvasTools(contentDir, createServerStub(), vi.fn());
    const show = getTool(tools, "canvas_show");

    const result = await show.handler({ name: "../escape", html: "<h1>nope</h1>", open_browser: false });

    expect(result).toMatch(/^Error: Canvas name/);
  });

  it("writes safe canvas content and tracks the open canvas", async () => {
    const contentDir = mkdtempSync(join(tmpdir(), "canvas-tools-"));
    const server = createServerStub();
    const tools = createCanvasTools(contentDir, server, vi.fn());
    const show = getTool(tools, "canvas_show");
    const list = getTool(tools, "canvas_list");

    await expect(show.handler({ name: "daily-report", html: "<h1>Hello</h1>", open_browser: false }))
      .resolves.toMatch(/Canvas \*\*daily-report\*\* is live/);

    expect(readFileSync(join(contentDir, "daily-report.html"), "utf8")).toContain("<h1>Hello</h1>");
    await expect(list.handler({})).resolves.toContain("daily-report");
    expect(server.start).toHaveBeenCalledOnce();
  });

  it("requires file inputs to be absolute HTML files", async () => {
    const contentDir = mkdtempSync(join(tmpdir(), "canvas-tools-"));
    const tools = createCanvasTools(contentDir, createServerStub(), vi.fn());
    const show = getTool(tools, "canvas_show");
    const htmlPath = join(contentDir, "source.html");
    const textPath = join(contentDir, "source.txt");
    writeFileSync(htmlPath, "<html><body>ok</body></html>");
    writeFileSync(textPath, "not html");

    await expect(show.handler({ name: "from-relative", file: "source.html", open_browser: false }))
      .resolves.toMatch(/file path must be absolute/);
    await expect(show.handler({ name: "from-text", file: textPath, open_browser: false }))
      .resolves.toMatch(/file must be an HTML file/);
    await expect(show.handler({ name: "from-html", file: htmlPath, open_browser: false }))
      .resolves.toMatch(/Canvas \*\*from-html\*\* is live/);
  });

  it("lists canvas html files on disk via canvas_library", async () => {
    const contentDir = mkdtempSync(join(tmpdir(), "canvas-tools-"));
    writeFileSync(join(contentDir, "repo-browser.html"), "<html></html>");
    writeFileSync(join(contentDir, "scratch.html"), "<html></html>");
    writeFileSync(join(contentDir, "ignore-me.txt"), "not html");

    const tools = createCanvasTools(contentDir, createServerStub(), vi.fn());
    const library = getTool(tools, "canvas_library");
    const result = await library.handler({});

    expect(result).toContain("repo-browser");
    expect(result).toContain("scratch");
    expect(result).not.toContain("ignore-me");
  });
});

function createServerStub() {
  return {
    start: vi.fn(async () => 43210),
    getPort: vi.fn(() => 0),
    reload: vi.fn(),
    closeClients: vi.fn(),
    stop: vi.fn(async () => undefined),
    isRunning: vi.fn(() => true),
  };
}

function getTool(tools, name) {
  const tool = tools.find((candidate) => candidate.name === name);
  if (!tool) throw new Error(`Missing tool: ${name}`);
  return tool;
}
