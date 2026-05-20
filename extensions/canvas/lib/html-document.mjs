export function prepareCanvasHtml(html, { fallbackTitle, title, injectTitle = false }) {
  if (isCompleteHtmlDocument(html)) {
    return injectTitle ? addTitleIfMissing(html, title) : html;
  }

  return wrapHtmlFragment(html, title || fallbackTitle);
}

function isCompleteHtmlDocument(html) {
  const lowerHtml = html.toLowerCase();
  return lowerHtml.includes("<!doctype") || lowerHtml.includes("<html");
}

function addTitleIfMissing(html, title) {
  if (!title || html.toLowerCase().includes("<title>")) {
    return html;
  }
  return html.replace("</head>", `  <title>${title}</title>\n</head>`);
}

function wrapHtmlFragment(html, title) {
  return `<!DOCTYPE html>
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
