# Canvas Extension: the Granny Rescue Guide

The phone rings.

> "Honey, the cat walked across the keyboard while the computer was turning on. Now it says something about boot options. Also, I need that Canvas thing."

You sigh, grab your keys, and drive over.

This guide is the whole rescue mission: get Granny out of the scary startup screen, install Canvas, and show her how to ask Copilot for a browser page when terminal text is not enough.

## Scene 1: the cat has summoned the BIOS

You walk in. The cat looks innocent. The computer does not.

The screen might say **BIOS**, **UEFI**, **Boot Menu**, **Setup Utility**, **Boot Manager**, or something equally unfriendly. Maybe the cat stepped on **F12**, **F2**, **Delete**, or **Esc** at exactly the wrong time.

Do this first:

1. Do **not** change settings.
2. Look for **Exit**, **Quit**, **Discard Changes**, **Continue**, or **Continue Boot**.
3. Choose the option that leaves **without saving changes**.
4. If you cannot find that option, hold the power button until the computer turns off, wait 10 seconds, then turn it back on.

The goal is boring: get back to the normal desktop. No hero BIOS work. No mysterious boot order adventures. Just leave.

## Scene 2: explain Canvas without making Granny regret calling

Once the desktop is back, you say:

> "Canvas is a helper for Copilot. When Copilot wants to show you something nicer than terminal text, Canvas opens a local browser page."

That is it. No lecture.

Canvas is good for things like:

- A dashboard of a project.
- A checklist of what needs fixing.
- A visual report of test results.
- A table of open pull requests.
- A simple form or page Copilot can update.

Canvas is **not** an app Granny opens from the Start menu. She talks to Copilot CLI, and Copilot uses Canvas when a browser page would help.

## Scene 3: install the thing

Open a terminal. Yes, the scary black box. Tell Granny this is the part where you do the wizard spell.

### Windows

Run:

```powershell
irm https://raw.githubusercontent.com/ipdelete/canvas/main/install.ps1 | iex
```

### macOS or Linux

Run:

```bash
bash -c "$(curl -fsSL https://raw.githubusercontent.com/ipdelete/canvas/main/install.sh)"
```

When the installer asks where to install Canvas:

- Choose **user-scoped** if Granny should have Canvas everywhere.
- Choose **repo-scoped** if Canvas should only work in the current project.

For Granny, **user-scoped** is usually the friendly choice.

After the install finishes, restart Copilot CLI. If Copilot CLI is already open, ask it:

```text
reload extensions
```

## Scene 4: prove it works before you drive home

Granny does not care about repository dashboards. Granny wants coupons.

In Copilot CLI, type something useful:

```text
Find today's best grocery coupons and show them in a big easy-to-read page.
```

Or:

```text
Make me a printable coupon checklist for the store.
```

If everything is working, Copilot can use Canvas and Microsoft Edge opens with a local page.

The important part for Granny:

> "You do not need to remember any commands. Ask Copilot for the coupons."

## Scene 5: the page updates like magic

Now try a follow-up. Granny squints at the screen and says the obvious:

```text
Make it bigger and easier to read.
```

That's what she said. Canvas can help Copilot update the same page with larger text, clearer sections, and less tiny nonsense.

Then she might ask:

```text
Sort the coupons by store aisle.
```

Canvas can refresh the same browser page. Granny does not need to mash refresh. The cat should not help.

## The secret tool names

Most people should use plain English. But if you are the person doing the rescue, these names help when troubleshooting:

| Tool | What it does |
| --- | --- |
| `canvas_show` | Opens a new browser page with HTML content. |
| `canvas_update` | Refreshes an open Canvas page with new content. |
| `canvas_close` | Closes one Canvas page, or all of them. |
| `canvas_list` | Shows which Canvas pages are open. |
| `canvas_library` | Lists saved Canvas pages on disk. |

Example direct tool-style request:

```text
Use canvas_show to open a page named granny-dashboard with a simple welcome message.
```

## If Edge does not open

Do not panic. Do the boring checklist:

1. Restart Copilot CLI.
2. Ask Copilot CLI to `reload extensions`.
3. Ask Copilot CLI to `list open canvases`.
4. Make sure Microsoft Edge is installed.
5. If Copilot prints a link starting with `http://127.0.0.1:`, copy it into a browser.

That `127.0.0.1` address means "this computer." It is local, not a public website.

## If Granny wants to stop Canvas

Tell Copilot:

```text
close all canvases
```

Or use the tool name:

```text
canvas_close name=all
```

Closing the browser tab is also fine.

## If you ever need to uninstall it

Delete the installed Canvas extension folder.

For a user-wide install:

```text
~/.copilot/extensions/canvas
```

For a repository-only install:

```text
.github/extensions/canvas
```

Then restart Copilot CLI.

## Final driveway speech

Before leaving, tell Granny:

> "If the weird startup screen comes back, exit without saving. If you need a visual page, ask Copilot to show one. If the cat touches the keyboard again, call me before touching the BIOS."

Then give the cat a suspicious look and go home.

The dude abides.
