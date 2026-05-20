import { describe, expect, it } from "vitest";

import { prepareCanvasHtml } from "../../extensions/canvas/lib/html-document.mjs";

describe("canvas html document preparation", () => {
  it("wraps html fragments in a complete document with viewport metadata", () => {
    expect(prepareCanvasHtml("<h1>Hello</h1>", { fallbackTitle: "daily-report" })).toBe(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>daily-report</title>
</head>
<body>
<h1>Hello</h1>
</body>
</html>`);
  });

  it("injects a requested title into a complete document only when asked", () => {
    const html = "<!doctype html><html><head></head><body>ok</body></html>";

    expect(prepareCanvasHtml(html, { fallbackTitle: "ignored", title: "Dashboard", injectTitle: true }))
      .toContain("<title>Dashboard</title>");
    expect(prepareCanvasHtml(html, { fallbackTitle: "ignored", title: "Dashboard" }))
      .toBe(html);
  });

  it("keeps existing document titles intact", () => {
    const html = "<html><head><title>Keep</title></head><body>ok</body></html>";

    expect(prepareCanvasHtml(html, { fallbackTitle: "ignored", title: "Replace", injectTitle: true }))
      .toBe(html);
  });
});
