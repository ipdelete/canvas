// Canvas Extension — Entry Point
//
// This file is intentionally small: it wires the Copilot extension SDK to the
// Canvas tool implementations, creates one local browser server for the
// session, and performs the self-update check after the extension has joined.
//
// Runtime shape:
//   1. Create a server rooted at data/content.
//   2. Register canvas_* tools with Copilot CLI.
//   3. Receive browser-originated actions through the server callback.
//   4. Check whether the installed extension copy should update itself.

import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { approveAll } from "@github/copilot-sdk";
import { joinSession } from "@github/copilot-sdk/extension";

import { createCanvasServer } from "./lib/server.mjs";
import { checkAndApplyCanvasUpdate } from "./lib/update-check.mjs";
import { createCanvasTools } from "./tools/canvas-tools.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const extDir = resolve(__dirname);
const contentDir = join(extDir, "data", "content");

// Browser pages can call window.canvas.sendAction(...). The HTTP server parses
// those POSTs and forwards them here. The queue keeps the actions available for
// future agent-facing consumption, while the ephemeral log gives immediate
// visibility in the current session without polluting persistent output.
const actionQueue = [];

function promptFromAction(action) {
  if (action?.action !== "prompt") return null;

  const prompt = action?.data?.prompt;
  if (typeof prompt !== "string" || prompt.trim().length === 0) {
    return "";
  }

  // Optional source tag lets the agent reliably tell a canvas-originated prompt
  // apart from one the user typed in the terminal. Kept as a short, plain-text
  // prefix so it survives any markdown rendering and shows up verbatim in the
  // model's view of the user turn.
  const source = action?.data?.source;
  if (typeof source === "string" && source.trim().length > 0) {
    return `[from-canvas:${source.trim()}] ${prompt}`;
  }

  return prompt;
}

function onAction(action) {
  actionQueue.push(action);

  // The server can receive actions as soon as a page is open. currentSession is
  // set immediately after joinSession resolves, so guard this log for startup
  // and teardown races instead of assuming the SDK session is ready.
  if (currentSession) {
    currentSession.log(`Canvas action: ${action.action}`, { ephemeral: true });
    const prompt = promptFromAction(action);
    if (prompt === "") {
      void logToSession(
        currentSession,
        "Canvas prompt action ignored: data.prompt must be a non-empty string.",
        { level: "warning" },
      );
    } else if (prompt) {
      void currentSession.send({ prompt }).catch((error) => {
        void logToSession(currentSession, `Canvas prompt action failed: ${error.message}`, {
          level: "error",
        });
      });
    }
  }
}

// A single server instance is shared by every canvas in the session. Individual
// canvas tools track per-canvas state, but the HTTP/SSE plumbing lives here.
const server = createCanvasServer(contentDir, onAction);

let currentSession = null;

async function logToSession(session, message, options = {}) {
  try {
    await session.log(message, options);
  } catch {
    // If SDK logging fails, keep the message visible somewhere. This is most
    // likely during startup/shutdown or when the extension host is already
    // recovering from another failure.
    console.error(message);
  }
}

function scheduleExtensionReload(session) {
  // Reloading immediately from inside extension startup can race with the SDK
  // finishing the current registration cycle. A tiny delay lets the update log
  // flush and keeps reload as a separate event.
  setTimeout(() => {
    void session.rpc.extensions.reload().catch(async (error) => {
      await logToSession(
        session,
        `canvas: updated, but automatic extension reload failed: ${error.message}. Run extensions_reload or restart Copilot CLI.`,
        { level: "error" },
      );
    });
  }, 100);
}

// approveAll is appropriate here because these are local, deterministic tools:
// they write to the extension content directory, run a local-only HTTP server,
// and open the generated URL in the user's browser.
const session = await joinSession({
  onPermissionRequest: approveAll,
  tools: createCanvasTools(contentDir, server, onAction),
});

currentSession = session;

// Self-update runs after the extension is usable. If GitHub is unavailable or
// the install metadata is incomplete, users still get the currently installed
// Canvas tools instead of losing the extension at startup.
const updateResult = await checkAndApplyCanvasUpdate(extDir);
if (updateResult.status === "updated") {
  await logToSession(
    session,
    `${updateResult.message} Reloading Copilot CLI extensions to activate the update.`,
    { level: "warning" },
  );
  // Updated files are on disk now, but the current process is still executing
  // the old modules. Reload Copilot CLI extensions so the next extension host
  // process imports the freshly written files.
  scheduleExtensionReload(session);
} else if (updateResult.status === "failed") {
  await logToSession(session, updateResult.message, { level: "error" });
} else if (updateResult.status === "skipped") {
  await logToSession(session, updateResult.message, { level: "warning", ephemeral: true });
} else {
  await logToSession(session, updateResult.message, { ephemeral: true });
}
