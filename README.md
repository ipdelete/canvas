# Canvas Copilot CLI Extension

Shareable packaging for the Canvas Copilot CLI extension.

Canvas lets Copilot CLI agents display rich HTML content in a local browser window, update it with live reload, and receive browser actions through a local back-channel.

## Install

For this private repository, clone with an authenticated GitHub CLI session first:

```powershell
gh repo clone ipdelete/canvas
cd canvas
.\install.ps1
```

On macOS/Linux:

```bash
gh repo clone ipdelete/canvas
cd canvas
./install.sh
```

If the repository is made public, you can also use the raw installer one-liners:

### Windows

```powershell
irm https://raw.githubusercontent.com/ipdelete/canvas/main/install.ps1 | iex
```

### macOS/Linux

```bash
bash -c "$(curl -fsSL https://raw.githubusercontent.com/ipdelete/canvas/main/install.sh)"
```

After installing, restart Copilot CLI or run `extensions_reload`.

## Manual install

Copy the extension folder into your Copilot CLI user extensions directory:

```text
extensions/canvas -> ~/.copilot/extensions/canvas
```

Then restart Copilot CLI or run `extensions_reload`.

## Extensions

- `canvas` - display and update local browser canvases from Copilot CLI.

See [`extensions/canvas/README.md`](extensions/canvas/README.md) for usage details.

## Uninstall

Delete the installed extension folder:

```text
~/.copilot/extensions/canvas
```

The installer only writes that folder and does not modify Copilot settings.
