import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

import { execFile } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, extname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { prepareCanvasHtml } from "../extensions/canvas/lib/html-document.mjs";
import { createCanvasServer } from "../extensions/canvas/lib/server.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const packageRoot = resolve(__dirname, "..");
const defaultContentDir = join(packageRoot, "extensions", "canvas", "data", "content");
const contentDir = process.env.PI_CANVAS_CONTENT_DIR || defaultContentDir;

const isWindows = process.platform === "win32";
const CANVAS_NAME_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;

type CanvasAction = {
  action?: string;
  data?: unknown;
  timestamp?: number;
};

function validateCanvasName(name: unknown): string | null {
  return typeof name === "string" && CANVAS_NAME_PATTERN.test(name)
    ? null
    : "Canvas name must be kebab-case using only lowercase letters, numbers, and hyphens, with no leading or trailing hyphen.";
}

function openBrowser(url: string) {
  const command = isWindows ? "cmd.exe" : process.platform === "darwin" ? "open" : "xdg-open";
  const args = isWindows
    ? ["/c", "start", "", "msedge", url]
    : process.platform === "darwin"
      ? ["-a", "Microsoft Edge", url]
      : [url];

  execFile(command, args, () => {});
}

function resolveContentPath(filename: string) {
  const root = resolve(contentDir);
  const target = resolve(root, filename);
  const rel = relative(root, target);
  if (rel.startsWith("..") || isAbsolute(rel)) {
    throw new Error(`Canvas content path escapes content directory: ${filename}`);
  }
  return target;
}

function writeContent(filename: string, html: string) {
  if (!existsSync(contentDir)) {
    mkdirSync(contentDir, { recursive: true });
  }
  writeFileSync(resolveContentPath(filename), html, "utf-8");
}

function readHtmlFile(filePath: string): { html: string } | { error: string } {
  if (!isAbsolute(filePath)) {
    return { error: `Error: file path must be absolute: ${filePath}` };
  }
  if (!existsSync(filePath)) {
    return { error: `Error: file not found: ${filePath}` };
  }
  if (!statSync(filePath).isFile()) {
    return { error: `Error: file is not a regular file: ${filePath}` };
  }
  const ext = extname(filePath).toLowerCase();
  if (ext !== ".html" && ext !== ".htm") {
    return { error: `Error: file must be an HTML file: ${filePath}` };
  }
  return { html: readFileSync(filePath, "utf-8") };
}

function textResult(text: string, details: Record<string, unknown> = {}) {
  return {
    content: [{ type: "text" as const, text }],
    details,
  };
}

export default function canvasPiExtension(pi: ExtensionAPI) {
  const actionQueue: CanvasAction[] = [];
  const openCanvases = new Map<string, { filename: string; url: string }>();

  const server = createCanvasServer(contentDir, (action: CanvasAction) => {
    actionQueue.push(action);
    pi.sendMessage(
      {
        customType: "canvas-action",
        content: `Canvas action: ${action.action || "unknown"}`,
        display: true,
        details: action,
      },
      { deliverAs: "steer", triggerTurn: true },
    );
  });

  pi.on("session_shutdown", async () => {
    await server.stop();
  });

  pi.registerTool({
    name: "canvas_show",
    label: "Canvas Show",
    description:
      "Display HTML content in the user's browser. Creates a local canvas page and opens it. " +
      "The HTML can be a full page or a fragment; a bridge script is auto-injected for live reload and browser actions.",
    promptSnippet: "Display rich HTML content in a local browser canvas with live reload.",
    promptGuidelines: [
      "Use canvas_show when the user asks for a visual dashboard, report, form, diagram, or rich HTML output.",
      "Use canvas_update to refresh an already-open canvas instead of opening a new browser tab.",
    ],
    parameters: Type.Object({
      name: Type.String({ description: "Canvas name. Kebab-case, e.g. daily-report or pr-dashboard." }),
      html: Type.Optional(Type.String({ description: "Full HTML content or an HTML fragment." })),
      file: Type.Optional(Type.String({ description: "Absolute path to an existing .html/.htm file to serve." })),
      title: Type.Optional(Type.String({ description: "Optional page title." })),
      open_browser: Type.Optional(Type.Boolean({ description: "Whether to open the browser. Defaults to true." })),
    }),
    async execute(_toolCallId, params) {
      const nameError = validateCanvasName(params.name);
      if (nameError) return textResult(`Error: ${nameError}`);
      if (!params.html && !params.file) return textResult("Error: either 'html' or 'file' must be provided.");

      const filename = `${params.name}.html`;
      if (params.file) {
        const source = readHtmlFile(params.file);
        if ("error" in source) return textResult(source.error);
        writeContent(filename, source.html);
      } else {
        const html = prepareCanvasHtml(params.html, {
          fallbackTitle: params.name,
          title: params.title,
          injectTitle: true,
        });
        writeContent(filename, html);
      }

      let port = server.getPort();
      if (!port) port = await server.start();

      const url = `http://127.0.0.1:${port}/${filename}`;
      openCanvases.set(params.name, { filename, url });

      const shouldOpen = params.open_browser !== false;
      if (shouldOpen) openBrowser(url);

      return textResult(`Canvas **${params.name}** is live at ${url}${shouldOpen ? " (opened in browser)" : ""}`, {
        name: params.name,
        url,
        contentDir,
      });
    },
  });

  pi.registerTool({
    name: "canvas_update",
    label: "Canvas Update",
    description: "Update an existing canvas. The browser auto-reloads via SSE.",
    parameters: Type.Object({
      name: Type.String({ description: "Canvas name to update." }),
      html: Type.String({ description: "New HTML content or fragment." }),
      title: Type.Optional(Type.String({ description: "Optional updated page title." })),
    }),
    async execute(_toolCallId, params) {
      const nameError = validateCanvasName(params.name);
      if (nameError) return textResult(`Error: ${nameError}`);

      const existing = openCanvases.get(params.name);
      if (!existing) return textResult(`Error: canvas '${params.name}' not found. Use canvas_show to create it first.`);

      const html = prepareCanvasHtml(params.html, {
        fallbackTitle: params.name,
        title: params.title,
      });
      writeContent(existing.filename, html);
      server.reload();

      return textResult(`Canvas **${params.name}** updated. Browser will auto-reload.`);
    },
  });

  pi.registerTool({
    name: "canvas_close",
    label: "Canvas Close",
    description: "Close a canvas. Use name='all' to close all canvases and stop the local server.",
    parameters: Type.Object({
      name: Type.String({ description: "Canvas name, or 'all'." }),
    }),
    async execute(_toolCallId, params) {
      if (params.name !== "all") {
        const nameError = validateCanvasName(params.name);
        if (nameError) return textResult(`Error: ${nameError}`);
      }

      if (params.name === "all") {
        const count = openCanvases.size;
        server.closeClients();
        await new Promise((resolve) => setTimeout(resolve, 200));
        openCanvases.clear();
        await server.stop();
        return textResult(`Closed ${count} canvas(es) and stopped the server.`);
      }

      const existing = openCanvases.get(params.name);
      if (!existing) return textResult(`Error: canvas '${params.name}' not found.`);

      server.closeClients();
      await new Promise((resolve) => setTimeout(resolve, 200));
      openCanvases.delete(params.name);

      if (openCanvases.size === 0) {
        await server.stop();
        return textResult(`Canvas **${params.name}** closed. Server stopped (no remaining canvases).`);
      }

      return textResult(`Canvas **${params.name}** closed. ${openCanvases.size} canvas(es) still active.`);
    },
  });

  pi.registerTool({
    name: "canvas_list",
    label: "Canvas List",
    description: "List all open canvases with their URLs.",
    parameters: Type.Object({}),
    async execute() {
      if (openCanvases.size === 0) return textResult("No canvases are open.");

      const lines = [...openCanvases.entries()].map(([name, info]) => `• **${name}** — ${info.url}`);
      const status = server.isRunning()
        ? `Server running on port ${server.getPort()}`
        : "Server not running";

      return textResult(`${lines.join("\n")}\n\n${status}`, {
        canvases: [...openCanvases.entries()].map(([name, info]) => ({ name, ...info })),
      });
    },
  });

  pi.registerTool({
    name: "canvas_library",
    label: "Canvas Library",
    description: "List canvas HTML files saved on disk in the content directory.",
    parameters: Type.Object({}),
    async execute() {
      if (!existsSync(contentDir)) {
        return textResult("No canvases on disk (content directory does not exist).", { contentDir });
      }

      const entries = readdirSync(contentDir)
        .filter((name) => name.toLowerCase().endsWith(".html") || name.toLowerCase().endsWith(".htm"))
        .sort();

      if (entries.length === 0) return textResult("No canvases on disk.", { contentDir });

      const lines = entries.map((filename) => {
        const name = filename.replace(/\.html?$/i, "");
        const path = resolveContentPath(filename);
        const open = openCanvases.has(name) ? " (open)" : "";
        return `• **${name}**${open} — ${path}`;
      });

      return textResult(`${lines.join("\n")}\n\nOpen one with: canvas_show name=<name> file=<path>`, {
        contentDir,
        files: entries,
      });
    },
  });

  pi.registerTool({
    name: "canvas_actions",
    label: "Canvas Actions",
    description: "Read and optionally clear browser actions sent by canvas pages through window.canvas.sendAction().",
    parameters: Type.Object({
      clear: Type.Optional(Type.Boolean({ description: "Clear queued actions after reading. Defaults to false." })),
    }),
    async execute(_toolCallId, params) {
      if (actionQueue.length === 0) return textResult("No canvas actions are queued.");

      const actions = [...actionQueue];
      if (params.clear) actionQueue.length = 0;

      return textResult(JSON.stringify(actions, null, 2), { actions, cleared: params.clear === true });
    },
  });

  pi.registerCommand("canvas-list", {
    description: "List open Canvas browser canvases",
    handler: async (_args, ctx) => {
      if (openCanvases.size === 0) {
        ctx.ui.notify("No canvases are open.", "info");
        return;
      }
      ctx.ui.notify([...openCanvases.entries()].map(([name, info]) => `${name}: ${info.url}`).join("\n"), "info");
    },
  });
}
