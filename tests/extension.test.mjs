import { afterEach, describe, expect, it, vi } from "vitest";

const approveAll = vi.hoisted(() => Symbol("approveAll"));
const joinSessionMock = vi.hoisted(() => vi.fn());

vi.mock("@github/copilot-sdk", () => ({ approveAll }), { virtual: true });
vi.mock("@github/copilot-sdk/extension", () => ({ joinSession: joinSessionMock }), { virtual: true });

describe("canvas extension entrypoint", () => {
  afterEach(() => {
    vi.clearAllMocks();
    vi.resetModules();
    vi.doUnmock("../extensions/canvas/lib/update-check.mjs");
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("registers canvas tools and logs ordinary update statuses ephemerally", async () => {
    const { session, checkAndApplyCanvasUpdate } = await importExtensionWithUpdate({
      status: "current",
      message: "canvas: up to date at abc1234",
    });

    expect(joinSessionMock).toHaveBeenCalledWith({
      onPermissionRequest: approveAll,
      tools: expect.arrayContaining([
        expect.objectContaining({ name: "canvas_show" }),
        expect.objectContaining({ name: "canvas_update" }),
        expect.objectContaining({ name: "canvas_close" }),
        expect.objectContaining({ name: "canvas_list" }),
        expect.objectContaining({ name: "canvas_library" }),
      ]),
    });
    expect(checkAndApplyCanvasUpdate).toHaveBeenCalledWith(expect.stringContaining("extensions/canvas"));
    expect(session.log).toHaveBeenCalledWith("canvas: up to date at abc1234", { ephemeral: true });
  });

  it("logs skipped updates as ephemeral warnings", async () => {
    const { session } = await importExtensionWithUpdate({
      status: "skipped",
      message: "canvas: skipped for science",
    });

    expect(session.log).toHaveBeenCalledWith("canvas: skipped for science", {
      level: "warning",
      ephemeral: true,
    });
  });

  it("logs failed updates as errors and falls back to stderr if session logging fails", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { session } = await importExtensionWithUpdate(
      { status: "failed", message: "canvas: boom" },
      { log: vi.fn(async () => { throw new Error("log unavailable"); }) },
    );

    expect(session.log).toHaveBeenCalledWith("canvas: boom", { level: "error" });
    expect(errorSpy).toHaveBeenCalledWith("canvas: boom");
  });

  it("reloads extensions after an update and reports reload failures", async () => {
    vi.useFakeTimers();
    const { session } = await importExtensionWithUpdate(
      { status: "updated", message: "canvas: updated from old to new." },
      { rpc: { extensions: { reload: vi.fn(async () => { throw new Error("reload denied"); }) } } },
    );

    expect(session.log).toHaveBeenCalledWith(
      "canvas: updated from old to new. Reloading Copilot CLI extensions to activate the update.",
      { level: "warning" },
    );

    await vi.advanceTimersByTimeAsync(100);

    expect(session.rpc.extensions.reload).toHaveBeenCalledOnce();
    expect(session.log).toHaveBeenCalledWith(
      "canvas: updated, but automatic extension reload failed: reload denied. Run extensions_reload or restart Copilot CLI.",
      { level: "error" },
    );
  });

  it("routes browser actions from a real canvas server back into the session log", async () => {
    const { session, tools } = await importExtensionWithUpdate({
      status: "current",
      message: "canvas: up to date at abc1234",
    });
    const show = getTool(tools, "canvas_show");
    const close = getTool(tools, "canvas_close");
    const result = await show.handler({
      name: "entry-action",
      html: "<button>Send</button>",
      open_browser: false,
    });
    const url = result.match(/http:\/\/127\.0\.0\.1:\d+\/entry-action\.html/)?.[0];

    expect(url).toBeTruthy();
    await expect(fetch(new URL("/_action", url), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "clicked", data: { id: 1 } }),
    })).resolves.toMatchObject({ status: 200 });
    await close.handler({ name: "all" });

    expect(session.log).toHaveBeenCalledWith("Canvas action: clicked", { ephemeral: true });
  });

  it("queues browser actions that arrive before the SDK session is ready", async () => {
    const session = {
      log: vi.fn(async () => undefined),
      rpc: { extensions: { reload: vi.fn(async () => undefined) } },
    };
    await importExtensionWithUpdate(
      { status: "current", message: "canvas: up to date at abc1234" },
      session,
      async (tools) => {
        const show = getTool(tools, "canvas_show");
        const close = getTool(tools, "canvas_close");
        const result = await show.handler({
          name: "early-action",
          html: "<button>Too soon</button>",
          open_browser: false,
        });
        const url = result.match(/http:\/\/127\.0\.0\.1:\d+\/early-action\.html/)?.[0];
        await fetch(new URL("/_action", url), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "early", data: {} }),
        });
        await close.handler({ name: "all" });
      },
    );

    expect(session.log).not.toHaveBeenCalledWith("Canvas action: early", { ephemeral: true });
    expect(session.log).toHaveBeenCalledWith("canvas: up to date at abc1234", { ephemeral: true });
  });
});

async function importExtensionWithUpdate(updateResult, sessionOverrides = {}, beforeResolve) {
  const checkAndApplyCanvasUpdate = vi.fn(async () => updateResult);
  vi.doMock("../extensions/canvas/lib/update-check.mjs", () => ({ checkAndApplyCanvasUpdate }));

  const session = {
    log: vi.fn(async () => undefined),
    rpc: { extensions: { reload: vi.fn(async () => undefined) } },
    ...sessionOverrides,
  };
  joinSessionMock.mockImplementationOnce(async ({ tools }) => {
    if (beforeResolve) {
      await beforeResolve(tools);
    }
    return session;
  });

  await import(/* @vite-ignore */ `../extensions/canvas/extension.mjs?test=${Date.now()}-${Math.random()}`);
  const tools = joinSessionMock.mock.calls.at(-1)[0].tools;
  return { session, tools, checkAndApplyCanvasUpdate };
}

function getTool(tools, name) {
  const tool = tools.find((candidate) => candidate.name === name);
  if (!tool) throw new Error(`Missing tool: ${name}`);
  return tool;
}
