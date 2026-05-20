// Canvas tools — canvas_show, canvas_update, canvas_close, canvas_list,
// canvas_library.
//
// These tool definitions are the agent-facing API. The handlers translate
// Copilot tool calls into filesystem writes, browser launches, server reloads,
// and lightweight in-memory bookkeeping for the current extension process.

import { writeFileSync, readFileSync, mkdirSync, existsSync, statSync, readdirSync } from "node:fs";
import { extname, isAbsolute, join, relative, resolve } from "node:path";
import { execFile } from "node:child_process";

const isWindows = process.platform === "win32";

// Canvas names become both user-visible identifiers and filenames. Keep them
// boring and URL-safe so they can be safely embedded as "<name>.html".
const CANVAS_NAME_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;

export function validateCanvasName(name) {
  return typeof name === "string" && CANVAS_NAME_PATTERN.test(name)
    ? null
    : "Canvas name must be kebab-case using only lowercase letters, numbers, and hyphens, with no leading or trailing hyphen.";
}

function openBrowser(url) {
  // Prefer Microsoft Edge because Canvas is designed as a visual companion to
  // Copilot CLI and the README documents Edge as the default target.
  const command = isWindows ? "cmd.exe" : process.platform === "darwin" ? "open" : "xdg-open";
  const args = isWindows
    ? ["/c", "start", "", "msedge", url]
    : process.platform === "darwin"
      ? ["-a", "Microsoft Edge", url]
      : [url];

  // Browser launch is best-effort. The canvas is still created and the URL is
  // returned to the agent even if the local opener command fails.
  execFile(command, args, () => {});
}

function resolveContentPath(contentDir, filename) {
  // Tool inputs should never be able to write outside data/content, even if a
  // future caller accidentally passes "../" or an absolute path as filename.
  const root = resolve(contentDir);
  const target = resolve(root, filename);
  const rel = relative(root, target);
  /* v8 ignore next -- callers only pass validated names or readdir entries. */
  if (rel.startsWith("..") || isAbsolute(rel)) {
    throw new Error(`Canvas content path escapes content directory: ${filename}`);
  }
  return target;
}

function writeContent(contentDir, filename, html) {
  // The content directory is gitignored and may not exist in a fresh install.
  // Create it lazily the first time a canvas is shown or updated.
  if (!existsSync(contentDir)) {
    mkdirSync(contentDir, { recursive: true });
  }
  writeFileSync(resolveContentPath(contentDir, filename), html, "utf-8");
}

function readHtmlFile(filePath) {
  // File-based canvases copy an existing HTML file into the managed content
  // directory. Requiring absolute paths avoids ambiguity about the agent's
  // current working directory versus the extension's directory.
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
  // Only serve HTML through this tool. Asset files can still be referenced by
  // generated HTML if they already live in the content directory.
  if (ext !== ".html" && ext !== ".htm") {
    return { error: `Error: file must be an HTML file: ${filePath}` };
  }
  return { html: readFileSync(filePath, "utf-8") };
}

export function createCanvasTools(contentDir, server, onAction) {
  // Track open canvases for this extension process only. Files remain on disk,
  // but "open" means the current server knows the URL and can push reloads.
  const openCanvases = new Map();

  return [
    {
      name: "canvas_show",
      description:
        "Display HTML content in the user's browser. Creates a local canvas page and opens it in Edge. " +
        "The HTML can be a full page or a fragment — a bridge script is auto-injected for live reload. " +
        "Use this for dashboards, reports, visualizations, forms, or any rich visual output.",
      parameters: {
        type: "object",
        properties: {
          name: {
            type: "string",
            description: "Canvas name (used as identifier). Kebab-case, e.g. 'daily-report', 'pr-dashboard'",
          },
          html: {
            type: "string",
            description: "Full HTML content to display. Can be a complete page or fragment. Not required if 'file' is provided.",
          },
          file: {
            type: "string",
            description: "Absolute path to an existing HTML file to serve. The file is copied into the canvas content directory. Use instead of 'html' to serve a pre-built file.",
          },
          title: {
            type: "string",
            description: "Optional page title. Used if html doesn't include a <title> tag.",
          },
          open_browser: {
            type: "boolean",
            description: "Whether to open the browser. Defaults to true. Set false to update content without opening a new tab.",
          },
        },
        required: ["name"],
      },
      handler: async (args) => {
        // Validate before touching the filesystem so bad tool calls produce a
        // clear error and never create awkward filenames.
        const nameError = validateCanvasName(args.name);
        if (nameError) {
          return `Error: ${nameError}`;
        }
        if (!args.html && !args.file) {
          return "Error: either 'html' or 'file' must be provided.";
        }

        const filename = `${args.name}.html`;

        if (args.file) {
          // File mode copies the source into Canvas' own content directory. The
          // server then only needs to expose one trusted root.
          const source = readHtmlFile(args.file);
          if (source.error) {
            return source.error;
          }
          writeContent(contentDir, filename, source.html);
        } else {
          let html = args.html;

          // Agents often emit fragments ("<div>...</div>") instead of complete
          // documents. Wrap those fragments so the browser gets charset,
          // viewport, and title metadata consistently.
          if (!html.toLowerCase().includes("<!doctype") && !html.toLowerCase().includes("<html")) {
            const title = args.title || args.name;
            html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${title}</title>
</head>
<body>
${html}
</body>
</html>`;
          } else if (args.title && !html.toLowerCase().includes("<title>")) {
            // If the caller provided a full document but forgot a title, inject
            // one into the existing head rather than wrapping the whole page.
            html = html.replace("</head>", `  <title>${args.title}</title>\n</head>`);
          }

          writeContent(contentDir, filename, html);
        }

        // Start the shared HTTP server lazily. A session that never opens a
        // canvas should not consume a port.
        let port = server.getPort();
        if (!port) {
          port = await server.start();
        }

        const url = `http://127.0.0.1:${port}/${filename}`;
        // Store the URL after content is written and the server has a port so
        // later update/list/close calls have a complete record.
        openCanvases.set(args.name, { filename, url });

        const shouldOpen = args.open_browser !== false;
        if (shouldOpen) {
          openBrowser(url);
        }

        return `Canvas **${args.name}** is live at ${url}${shouldOpen ? " (opened in Edge)" : ""}`;
      },
    },

    {
      name: "canvas_update",
      description:
        "Update the content of an existing canvas. The browser auto-reloads via SSE — no need to reopen. " +
        "Use this to refresh dashboards, update reports, or push new content to an already-open canvas.",
      parameters: {
        type: "object",
        properties: {
          name: {
            type: "string",
            description: "Canvas name to update (must have been created with canvas_show)",
          },
          html: {
            type: "string",
            description: "New HTML content to display",
          },
          title: {
            type: "string",
            description: "Optional updated page title",
          },
        },
        required: ["name", "html"],
      },
      handler: async (args) => {
        // Updates are intentionally limited to canvases created in this process:
        // the in-memory map gives us the exact filename and tells us the browser
        // should already have the bridge connected for live reload.
        const nameError = validateCanvasName(args.name);
        if (nameError) {
          return `Error: ${nameError}`;
        }
        const existing = openCanvases.get(args.name);
        if (!existing) {
          return `Error: canvas '${args.name}' not found. Use canvas_show to create it first.`;
        }

        let html = args.html;
        // Keep fragment handling consistent with canvas_show so callers can use
        // the same HTML style for initial render and subsequent refreshes.
        if (!html.toLowerCase().includes("<!doctype") && !html.toLowerCase().includes("<html")) {
          const title = args.title || args.name;
          html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${title}</title>
</head>
<body>
${html}
</body>
</html>`;
        }

        writeContent(contentDir, existing.filename, html);
        // The browser bridge listens for this message and reloads the page,
        // causing the no-store static response to fetch the newly written HTML.
        server.reload();

        return `Canvas **${args.name}** updated. Browser will auto-reload.`;
      },
    },

    {
      name: "canvas_close",
      description:
        "Close a canvas and optionally stop the canvas server. " +
        "Removes the canvas content. If no canvases remain, stops the server.",
      parameters: {
        type: "object",
        properties: {
          name: {
            type: "string",
            description: "Canvas name to close. Use 'all' to close all canvases and stop the server.",
          },
        },
        required: ["name"],
      },
      handler: async (args) => {
        // "all" is a convenience sentinel, not a canvas filename, so validate
        // normal names only.
        if (args.name !== "all") {
          const nameError = validateCanvasName(args.name);
          if (nameError) {
            return `Error: ${nameError}`;
          }
        }
        if (args.name === "all") {
          const count = openCanvases.size;
          // Ask browser tabs to close before tearing down SSE connections and
          // the server. Some browsers may ignore window.close(), but the server
          // state still shuts down deterministically.
          server.closeClients();
          await new Promise((r) => setTimeout(r, 200));
          openCanvases.clear();
          await server.stop();
          return `Closed ${count} canvas(es) and stopped the server.`;
        }

        const existing = openCanvases.get(args.name);
        if (!existing) {
          return `Error: canvas '${args.name}' not found.`;
        }

        // closeClients currently broadcasts to all connected pages because SSE
        // clients are tracked at the server level, not per canvas. The in-memory
        // map below still removes only the requested canvas from CLI state.
        server.closeClients();
        await new Promise((r) => setTimeout(r, 200));
        openCanvases.delete(args.name);

        // Stop server if no canvases remain. Keeping it alive while other
        // canvases are open preserves their URLs and SSE connections.
        if (openCanvases.size === 0) {
          await server.stop();
          return `Canvas **${args.name}** closed. Server stopped (no remaining canvases).`;
        }

        return `Canvas **${args.name}** closed. ${openCanvases.size} canvas(es) still active.`;
      },
    },

    {
      name: "canvas_list",
      description: "List all open canvases with their URLs.",
      parameters: { type: "object", properties: {} },
      handler: async () => {
        // This reports live in-memory canvases, not every HTML file on disk.
        // Use canvas_library for the persistent disk inventory.
        if (openCanvases.size === 0) {
          return "No canvases are open.";
        }

        const lines = [];
        for (const [name, info] of openCanvases) {
          lines.push(`• **${name}** — ${info.url}`);
        }

        // Include server state to make debugging stale URLs or closed canvases
        // easier from the agent transcript.
        const status = server.isRunning()
          ? `Server running on port ${server.getPort()}`
          : "Server not running";

        return `${lines.join("\n")}\n\n${status}`;
      },
    },
    {
      name: "canvas_library",
      description:
        "List canvas HTML files saved on disk in the content directory. " +
        "Includes shipped canvases (like repo-browser) and any previously created canvases. " +
        "Use this to discover available canvases that can be opened with canvas_show.",
      parameters: { type: "object", properties: {} },
      handler: async () => {
        // The library is disk-backed, so it can show shipped canvases and
        // previously generated canvases even before a server has been started.
        if (!existsSync(contentDir)) {
          return "No canvases on disk (content directory does not exist).";
        }

        const entries = readdirSync(contentDir)
          // Only expose HTML documents as directly openable canvases.
          .filter((name) => name.toLowerCase().endsWith(".html") || name.toLowerCase().endsWith(".htm"))
          .sort();

        if (entries.length === 0) {
          return "No canvases on disk.";
        }

        const lines = entries.map((filename) => {
          const name = filename.replace(/\.html?$/i, "");
          const path = resolveContentPath(contentDir, filename);
          // Mark files that also have an active in-memory canvas record.
          const open = openCanvases.has(name) ? " (open)" : "";
          return `• **${name}**${open} — ${path}`;
        });

        return `${lines.join("\n")}\n\nOpen one with: canvas_show name=<name> file=<path>`;
      },
    },
  ];
}
