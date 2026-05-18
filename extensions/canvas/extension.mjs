// Canvas Extension — Entry Point
// Registers canvas tools with the Copilot CLI session.
// Provides a local HTTP server for displaying HTML canvases in the browser.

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

// Action queue — user actions from the browser are stored here
// and can be consumed by the agent via session events
const actionQueue = [];

function onAction(action) {
  actionQueue.push(action);
  // Log to session if available
  if (currentSession) {
    currentSession.log(`Canvas action: ${action.action}`, { ephemeral: true });
  }
}

const server = createCanvasServer(contentDir, onAction);

let currentSession = null;

async function logToSession(session, message, options = {}) {
  try {
    await session.log(message, options);
  } catch {
    console.error(message);
  }
}

function scheduleExtensionReload(session) {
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

const session = await joinSession({
  onPermissionRequest: approveAll,
  tools: createCanvasTools(contentDir, server, onAction),
});

currentSession = session;

const updateResult = await checkAndApplyCanvasUpdate(extDir);
if (updateResult.status === "updated") {
  await logToSession(
    session,
    `${updateResult.message} Reloading Copilot CLI extensions to activate the update.`,
    { level: "warning" },
  );
  scheduleExtensionReload(session);
} else if (updateResult.status === "failed") {
  await logToSession(session, updateResult.message, { level: "error" });
} else if (updateResult.status === "skipped") {
  await logToSession(session, updateResult.message, { level: "warning", ephemeral: true });
} else {
  await logToSession(session, updateResult.message, { ephemeral: true });
}
