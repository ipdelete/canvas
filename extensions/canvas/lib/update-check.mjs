import { createHash } from "node:crypto";
import { constants } from "node:fs";
import {
  copyFile,
  mkdir,
  open,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { dirname, isAbsolute, join, relative } from "node:path";

// The installer writes metadata that says which repository/branch/commit this
// extension copy came from. The auto-updater only trusts the canonical repo and
// uses these defaults when older metadata omits optional fields.
const DEFAULT_REPO = "ipdelete/canvas";
const DEFAULT_BRANCH = "main";
const METADATA_FILE = ".canvas-install.json";
const MANIFEST_FILE = "canvas-manifest.json";
const LOCK_FILE = ".canvas-update.lock";
const FETCH_TIMEOUT_MS = 10_000;

function isAutoUpdateDisabled() {
  // Support common truthy spellings so users can disable network update checks
  // from shells, CI, or debugging sessions without remembering one exact value.
  return /^(1|true|yes)$/i.test(process.env.CANVAS_DISABLE_AUTO_UPDATE || "");
}

async function readJsonFile(filePath) {
  const raw = await readFile(filePath, "utf8");
  return JSON.parse(raw);
}

async function readInstallMetadata(extensionDir) {
  return readJsonFile(join(extensionDir, METADATA_FILE));
}

async function readLocalManifest(extensionDir) {
  try {
    return await readJsonFile(join(extensionDir, MANIFEST_FILE));
  } catch {
    // Older installs may not have a manifest yet. That should not block a new
    // manifest-driven update; it only means there are no stale files to prune.
    return null;
  }
}

async function fetchWithTimeout(url, options = {}) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    // Keep all GitHub calls bounded and identifiable. The updater runs during
    // extension startup, so hanging network calls would otherwise delay tools.
    const response = await fetch(url, {
      ...options,
      signal: controller.signal,
      headers: {
        Accept: "application/vnd.github+json",
        "User-Agent": "copilot-canvas-extension",
        ...options.headers,
      },
    });

    if (!response.ok) {
      throw new Error(`GitHub returned ${response.status} ${response.statusText}`);
    }

    return response;
  } finally {
    clearTimeout(timeout);
  }
}

async function fetchLatestCommit(repo, branch) {
  // Resolve a branch name to its current commit SHA through GitHub's refs API.
  const response = await fetchWithTimeout(`https://api.github.com/repos/${repo}/git/ref/heads/${branch}`);
  const ref = await response.json();
  return ref?.object?.sha;
}

async function fetchRawBuffer(repo, commit, relativePath) {
  // Encode each path segment independently so slashes keep their directory
  // meaning while spaces or other special characters remain safe in the URL.
  const encodedPath = relativePath
    .split("/")
    .map((part) => encodeURIComponent(part))
    .join("/");
  const response = await fetchWithTimeout(
    `https://raw.githubusercontent.com/${repo}/${commit}/extensions/canvas/${encodedPath}`,
    { headers: { Accept: "application/octet-stream" } },
  );
  return Buffer.from(await response.arrayBuffer());
}

async function fetchManifest(repo, commit) {
  // The manifest is fetched from the target commit first. Every subsequent file
  // download is verified against the SHA-256 hashes listed in this manifest.
  const buffer = await fetchRawBuffer(repo, commit, MANIFEST_FILE);
  const manifest = JSON.parse(buffer.toString("utf8"));
  validateManifest(manifest);
  return manifest;
}

function validateManifest(manifest) {
  // Schema validation is intentionally strict because the manifest controls
  // which local files can be overwritten during self-update.
  if (manifest?.schemaVersion !== 1 || !Array.isArray(manifest.files)) {
    throw new Error("Canvas manifest has an unsupported schema");
  }

  for (const file of manifest.files) {
    if (typeof file.path !== "string" || typeof file.sha256 !== "string") {
      throw new Error("Canvas manifest contains an invalid file entry");
    }
    validateRelativeManifestPath(file.path);
  }
  const paths = new Set(manifest.files.map((file) => file.path));
  // These files are the minimum viable extension. If a remote manifest omits
  // them, updating would leave the installed extension unable to start or serve.
  for (const requiredPath of ["extension.mjs", "tools/canvas-tools.mjs", "lib/server.mjs"]) {
    if (!paths.has(requiredPath)) {
      throw new Error(`Canvas manifest is missing required file: ${requiredPath}`);
    }
  }
}

function validateRelativeManifestPath(path) {
  // Managed files must stay inside the extension directory and must not include
  // generated/user content under data/. This prevents an update manifest from
  // escaping the install root or overwriting canvas output.
  if (
    !path ||
    isAbsolute(path) ||
    path.includes("\\") ||
    path.split("/").includes("..") ||
    path.startsWith("data/")
  ) {
    throw new Error(`Canvas manifest contains unsafe path: ${path}`);
  }
}

function resolveManifestPath(extensionDir, manifestPath) {
  // Validate before and after joining. The first check catches obvious unsafe
  // manifest entries; the relative() check catches platform/path edge cases.
  validateRelativeManifestPath(manifestPath);
  const target = join(extensionDir, ...manifestPath.split("/"));
  const rel = relative(extensionDir, target);
  /* v8 ignore next -- validateRelativeManifestPath prevents this fallback. */
  if (rel.startsWith("..") || isAbsolute(rel)) {
    throw new Error(`Canvas manifest path escapes extension directory: ${manifestPath}`);
  }
  return target;
}

function hashBuffer(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

function shortSha(sha) {
  // Human-readable log messages do not need a full 40-character commit SHA.
  return typeof sha === "string" ? sha.slice(0, 7) : "unknown";
}

async function acquireUpdateLock(extensionDir) {
  // O_EXCL makes lock creation atomic: exactly one extension host process wins.
  // Other concurrent sessions skip updating and keep using their current copy.
  const lockPath = join(extensionDir, LOCK_FILE);
  try {
    const handle = await open(lockPath, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY);
    await handle.writeFile(JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }));
    return {
      async release() {
        // Close the file handle before unlinking so Windows can remove it too.
        await handle.close();
        await rm(lockPath, { force: true });
      },
    };
  } catch (error) {
    if (error?.code === "EEXIST") {
      return null;
    }
    /* v8 ignore next -- non-EEXIST lock creation failures are platform-specific. */
    throw error;
  }
}

async function stageManifestFiles(extensionDir, repo, commit, manifest) {
  // Download into a temporary staging directory first. The installed extension
  // is only modified after every file has downloaded and passed hash checks.
  const stageDir = join(extensionDir, `.canvas-update-${process.pid}-${Date.now()}`);
  await mkdir(stageDir, { recursive: true });

  try {
    for (const file of manifest.files) {
      const buffer = await fetchRawBuffer(repo, commit, file.path);
      const actualHash = hashBuffer(buffer);
      // Hash verification binds the downloaded bytes to the manifest. If raw
      // content is corrupted, stale, or tampered with, abort before touching the
      // installed files.
      if (actualHash !== file.sha256) {
        throw new Error(`Hash mismatch for ${file.path}`);
      }

      const stagedPath = join(stageDir, ...file.path.split("/"));
      // Manifest paths may include subdirectories such as lib/server.mjs.
      await mkdir(dirname(stagedPath), { recursive: true });
      await writeFile(stagedPath, buffer);
    }

    return stageDir;
  } catch (error) {
    // Failed staging should leave no partial update artifacts behind.
    await rm(stageDir, { recursive: true, force: true });
    throw error;
  }
}

async function replaceFileFromStage(extensionDir, stageDir, manifestPath) {
  // Copy to a sibling temp file and then rename into place. rename is atomic on
  // the same filesystem, so readers see either the old file or the new file.
  const targetPath = resolveManifestPath(extensionDir, manifestPath);
  const stagedPath = join(stageDir, ...manifestPath.split("/"));
  const tempPath = `${targetPath}.tmp-${process.pid}`;

  await mkdir(dirname(targetPath), { recursive: true });
  await copyFile(stagedPath, tempPath);
  await rename(tempPath, targetPath);
}

async function removeStaleManagedFiles(extensionDir, oldManifest, newManifest) {
  if (!oldManifest?.files) {
    return;
  }

  const newPaths = new Set(newManifest.files.map((file) => file.path));
  for (const oldFile of oldManifest.files) {
    if (newPaths.has(oldFile.path)) {
      continue;
    }

    // Only files listed in the old manifest are eligible for removal. Anything
    // user-created or generated outside the managed manifest is left alone.
    const targetPath = resolveManifestPath(extensionDir, oldFile.path);
    await rm(targetPath, { force: true });
  }
}

async function writeInstallMetadata(extensionDir, metadata, latestCommit) {
  // Preserve install provenance where possible while recording the commit now
  // present on disk. Future startup checks compare installedCommit to main.
  const nextMetadata = {
    schemaVersion: 1,
    repo: metadata.repo || DEFAULT_REPO,
    branch: metadata.branch || DEFAULT_BRANCH,
    installedCommit: latestCommit,
    installedAt: new Date().toISOString(),
    installScope: metadata.installScope || "unknown",
  };

  await writeFile(join(extensionDir, METADATA_FILE), `${JSON.stringify(nextMetadata, null, 2)}\n`, "utf8");
}

async function applyUpdate(extensionDir, metadata, latestCommit, manifest) {
  // The local manifest tells us what the previous managed file set looked like,
  // which is needed to remove files that the new version no longer manages.
  const oldManifest = await readLocalManifest(extensionDir);
  if (oldManifest) {
    validateManifest(oldManifest);
  }

  const repo = metadata.repo || DEFAULT_REPO;
  const stageDir = await stageManifestFiles(extensionDir, repo, latestCommit, manifest);

  try {
    // Replace every managed file from the fully verified staging directory.
    for (const file of manifest.files) {
      await replaceFileFromStage(extensionDir, stageDir, file.path);
    }

    // Write manifest and metadata last so an interrupted update is less likely
    // to claim a commit is installed before its files are actually in place.
    await removeStaleManagedFiles(extensionDir, oldManifest, manifest);
    await writeFile(join(extensionDir, MANIFEST_FILE), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
    await writeInstallMetadata(extensionDir, metadata, latestCommit);
  } finally {
    await rm(stageDir, { recursive: true, force: true });
  }
}

export async function checkAndApplyCanvasUpdate(extensionDir) {
  if (isAutoUpdateDisabled()) {
    return {
      status: "skipped",
      message: "canvas: auto-update skipped because CANVAS_DISABLE_AUTO_UPDATE is set.",
    };
  }

  let metadata;
  try {
    metadata = await readInstallMetadata(extensionDir);
  } catch {
    // Source checkouts and manually copied extension folders may not have
    // installer metadata. Skip cleanly instead of guessing where to update from.
    return {
      status: "skipped",
      message: `canvas: auto-update skipped; install metadata missing. Reinstall from ${DEFAULT_REPO} to enable self-updates.`,
    };
  }

  if (metadata.schemaVersion && metadata.schemaVersion > 1) {
    // A newer installer may write fields this updater does not understand. Do
    // not risk rewriting an install whose metadata contract changed.
    return {
      status: "skipped",
      message: "canvas: auto-update skipped; install metadata schema is newer than this extension understands.",
    };
  }

  const repo = metadata.repo || DEFAULT_REPO;
  const branch = metadata.branch || DEFAULT_BRANCH;
  const installedCommit = metadata.installedCommit;

  if (repo !== DEFAULT_REPO) {
    // Even though metadata includes a repo field, this updater intentionally
    // refuses forks or arbitrary repositories. That keeps automatic code
    // replacement pinned to the known Canvas source.
    return {
      status: "failed",
      message: `canvas: auto-update refused unexpected source repository '${repo}'. Reinstall from ${DEFAULT_REPO}.`,
    };
  }

  if (!installedCommit || installedCommit === "unknown") {
    // Without a trustworthy baseline commit, we cannot distinguish an update
    // from a local/manual install. Reinstalling refreshes the metadata.
    return {
      status: "skipped",
      message: `canvas: auto-update skipped; installed commit is unknown. Reinstall from ${repo} to refresh metadata.`,
    };
  }

  try {
    const latestCommit = await fetchLatestCommit(repo, branch);
    if (!latestCommit) {
      throw new Error("GitHub response did not include a commit SHA");
    }

    if (latestCommit === installedCommit) {
      // Nothing to do; keep startup quiet except for an ephemeral status log.
      return {
        status: "current",
        message: `canvas: up to date at ${shortSha(installedCommit)}`,
      };
    }

    const lock = await acquireUpdateLock(extensionDir);
    if (!lock) {
      // Another extension host is already updating this same install directory.
      // Skipping avoids two processes interleaving writes.
      return {
        status: "skipped",
        message: "canvas: auto-update skipped; another Canvas update is already running.",
      };
    }

    try {
      const manifest = await fetchManifest(repo, latestCommit);
      await applyUpdate(extensionDir, metadata, latestCommit, manifest);
    } finally {
      // Always release the lock after a successful or failed update attempt.
      await lock.release();
    }

    return {
      status: "updated",
      oldCommit: installedCommit,
      newCommit: latestCommit,
      message: `canvas: updated from ${shortSha(installedCommit)} to ${shortSha(latestCommit)}.`,
    };
  } catch (error) {
    // Update failures should be visible, but they should not prevent the
    // already-installed extension from continuing to run.
    return {
      status: "failed",
      message: `canvas: auto-update failed: ${error.message}`,
    };
  }
}
