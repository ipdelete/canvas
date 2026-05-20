// Canvas server — local HTTP server with SSE live reload and action back-channel.
//
// The extension keeps all browser traffic on 127.0.0.1. The server has three
// jobs:
//   1. Serve generated/static files from the extension content directory.
//   2. Hold Server-Sent Events connections so tools can tell pages to reload.
//   3. Accept browser actions and forward them to the extension entry point.

import { createServer } from "node:http";
import { readFileSync, existsSync } from "node:fs";
import { extname, isAbsolute, relative, resolve } from "node:path";

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
};

/**
 * Bridge script injected into every served HTML page.
 *
 * The script deliberately has no build step and no external dependencies; it is
 * embedded as a string so generated HTML, shipped HTML, and copied HTML files
 * all receive the same live-reload/back-channel behavior at response time.
 */
const BRIDGE_SCRIPT = `
<script>
(function() {
  // SSE live reload — only reload on explicit "reload" events.
  // EventSource auto-reconnects on errors; no manual reload needed.
  var es = new EventSource('/_sse');
  es.onmessage = function(e) {
    if (e.data === 'reload') { location.reload(); }
    if (e.data === 'close') { window.close(); }
  };

  // Back-channel: canvas pages can send actions to the agent
  window.canvas = {
    sendAction: function(name, data) {
      return fetch('/_action', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: name, data: data || {}, timestamp: Date.now() })
      });
    }
  };
})();
</script>`;

/**
 * Create and manage a canvas HTTP server.
 *
 * The returned controller hides the Node http.Server object behind the narrow
 * operations the tools need: start lazily, broadcast reload/close messages, and
 * stop when the final canvas is closed.
 *
 * @param {string} contentDir - Directory to serve files from
 * @param {function} onAction - Callback when a user action is received
 * @returns {object} Server controller
 */
export function createCanvasServer(contentDir, onAction) {
  let server = null;
  let port = null;
  let sseClients = [];

  function handleRequest(req, res) {
    // Use a fixed base because incoming requests are origin-form paths, not
    // absolute URLs. URL gives us decoded query/path handling without trusting
    // any browser-provided Host header.
    /* v8 ignore next -- Node always supplies req.url for server requests. */
    const url = new URL(req.url ?? "/", "http://127.0.0.1");

    // Server-Sent Events endpoint. Each open canvas page connects here after
    // the bridge script loads. We keep the response object around so tool calls
    // can later write "reload" or "close" messages to every connected page.
    if (url.pathname === "/_sse") {
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        "Connection": "keep-alive",
        "Access-Control-Allow-Origin": "*",
      });
      res.write("data: connected\n\n");
      sseClients.push(res);
      req.on("close", () => {
        sseClients = sseClients.filter((c) => c !== res);
      });
      return;
    }

    // Action back-channel. Browser code calls window.canvas.sendAction(name,
    // data), which POSTs JSON here. The extension entry point receives the
    // parsed action and can expose/log it for the agent session.
    if (url.pathname === "/_action" && req.method === "POST") {
      let body = "";
      req.on("data", (chunk) => { body += chunk; });
      req.on("end", () => {
        try {
          const action = JSON.parse(body);
          if (onAction) onAction(action);
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end('{"ok":true}');
        } catch {
          res.writeHead(400);
          res.end('{"error":"invalid json"}');
        }
      });
      return;
    }

    // Static file serving. resolveServedFilePath confines every request to the
    // content directory, so generated canvases can reference sibling assets
    // without letting path traversal escape the extension data folder.
    let fullPath;
    try {
      fullPath = resolveServedFilePath(contentDir, url.pathname);
    } catch {
      res.writeHead(403);
      res.end("Forbidden");
      return;
    }

    if (!existsSync(fullPath)) {
      res.writeHead(404);
      res.end("Not found");
      return;
    }

    try {
      let content = readFileSync(fullPath);
      const ext = extname(fullPath).toLowerCase();
      const mime = MIME_TYPES[ext] || "application/octet-stream";

      // Inject the bridge on the way out instead of mutating files on disk. This
      // preserves the user's original HTML while making every served page live.
      if (ext === ".html") {
        let html = content.toString("utf-8");
        if (html.includes("</body>")) {
          html = html.replace("</body>", `${BRIDGE_SCRIPT}\n</body>`);
        } else if (html.includes("</html>")) {
          html = html.replace("</html>", `${BRIDGE_SCRIPT}\n</html>`);
        } else {
          html += BRIDGE_SCRIPT;
        }
        content = html;
      }

      // no-store matters for iterative agent output: canvas_update writes a new
      // file and sends an SSE reload, and the browser must fetch the fresh file
      // instead of serving a cached copy.
      res.writeHead(200, {
        "Content-Type": mime,
        "Cache-Control": "no-store",
      });
      res.end(content);
    } catch {
      res.writeHead(500);
      res.end("Server error");
    }
  }

  return {
    /** Start the server on a random available localhost port. */
    start() {
      return new Promise((resolve, reject) => {
        if (server) {
          resolve(port);
          return;
        }
        server = createServer(handleRequest);
        // Port 0 asks the OS for an available ephemeral port, avoiding fixed
        // port conflicts between concurrent Copilot sessions.
        server.listen(0, "127.0.0.1", () => {
          port = server.address().port;
          resolve(port);
        });
        /* v8 ignore next -- port 0 localhost binding should not fail in tests. */
        server.on("error", reject);
      });
    },

    /** Push an SSE reload event to all connected clients. */
    reload() {
      for (const client of sseClients) {
        try {
          client.write("data: reload\n\n");
        /* v8 ignore next -- real SSE response writes do not throw deterministically. */
        } catch { /* client disconnected */ }
      }
    },

    /** Push an SSE close event to all connected clients. */
    closeClients() {
      for (const client of sseClients) {
        try {
          client.write("data: close\n\n");
        /* v8 ignore next -- real SSE response writes do not throw deterministically. */
        } catch { /* client disconnected */ }
      }
    },

    /** Stop the server. */
    stop() {
      return new Promise((resolve) => {
        if (!server) {
          resolve();
          return;
        }

        // End open SSE responses before closing the server. Otherwise browsers
        // can hold long-lived connections while server.close waits for them.
        for (const client of sseClients) {
          /* v8 ignore next -- ending real SSE responses is not expected to throw. */
          try { client.end(); } catch { /* ok */ }
        }
        sseClients = [];
        server.close(() => {
          server = null;
          port = null;
          resolve();
        });
      });
    },

    /** Get the current port (null if not running). */
    getPort() { return port; },

    /** Check if server is running. */
    isRunning() { return server !== null; },
  };
}

export function resolveServedFilePath(contentDir, pathname) {
  // Treat "/" as a conventional index page, decode URL escapes once, and then
  // resolve against ".<path>" so absolute-looking request paths remain rooted
  // under contentDir.
  const root = resolve(contentDir);
  const decodedPathname = decodeURIComponent(pathname === "/" ? "/index.html" : pathname);
  const target = resolve(root, `.${decodedPathname}`);
  const rel = relative(root, target);

  // relative() catches both "../" traversal and platform-specific absolute
  // paths after resolution. This keeps every static response inside data/content.
  if (rel.startsWith("..") || isAbsolute(rel)) {
    throw new Error(`Canvas request path escapes content directory: ${pathname}`);
  }
  return target;
}
