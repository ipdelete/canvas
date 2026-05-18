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

const DEFAULT_REPO = "ipdelete/canvas";
const DEFAULT_BRANCH = "main";
const METADATA_FILE = ".canvas-install.json";
const MANIFEST_FILE = "canvas-manifest.json";
const LOCK_FILE = ".canvas-update.lock";
const FETCH_TIMEOUT_MS = 10_000;

function isAutoUpdateDisabled() {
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
    return null;
  }
}

async function fetchWithTimeout(url, options = {}) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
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
  const response = await fetchWithTimeout(`https://api.github.com/repos/${repo}/git/ref/heads/${branch}`);
  const ref = await response.json();
  return ref?.object?.sha;
}

async function fetchRawBuffer(repo, commit, relativePath) {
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
  const buffer = await fetchRawBuffer(repo, commit, MANIFEST_FILE);
  const manifest = JSON.parse(buffer.toString("utf8"));
  validateManifest(manifest);
  return manifest;
}

function validateManifest(manifest) {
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
  for (const requiredPath of ["extension.mjs", "tools/canvas-tools.mjs", "lib/server.mjs"]) {
    if (!paths.has(requiredPath)) {
      throw new Error(`Canvas manifest is missing required file: ${requiredPath}`);
    }
  }
}

function validateRelativeManifestPath(path) {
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
  validateRelativeManifestPath(manifestPath);
  const target = join(extensionDir, ...manifestPath.split("/"));
  const rel = relative(extensionDir, target);
  if (rel.startsWith("..") || isAbsolute(rel)) {
    throw new Error(`Canvas manifest path escapes extension directory: ${manifestPath}`);
  }
  return target;
}

function hashBuffer(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

function shortSha(sha) {
  return typeof sha === "string" ? sha.slice(0, 7) : "unknown";
}

async function acquireUpdateLock(extensionDir) {
  const lockPath = join(extensionDir, LOCK_FILE);
  try {
    const handle = await open(lockPath, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY);
    await handle.writeFile(JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }));
    return {
      async release() {
        await handle.close();
        await rm(lockPath, { force: true });
      },
    };
  } catch (error) {
    if (error?.code === "EEXIST") {
      return null;
    }
    throw error;
  }
}

async function stageManifestFiles(extensionDir, repo, commit, manifest) {
  const stageDir = join(extensionDir, `.canvas-update-${process.pid}-${Date.now()}`);
  await mkdir(stageDir, { recursive: true });

  try {
    for (const file of manifest.files) {
      const buffer = await fetchRawBuffer(repo, commit, file.path);
      const actualHash = hashBuffer(buffer);
      if (actualHash !== file.sha256) {
        throw new Error(`Hash mismatch for ${file.path}`);
      }

      const stagedPath = join(stageDir, ...file.path.split("/"));
      await mkdir(dirname(stagedPath), { recursive: true });
      await writeFile(stagedPath, buffer);
    }

    return stageDir;
  } catch (error) {
    await rm(stageDir, { recursive: true, force: true });
    throw error;
  }
}

async function replaceFileFromStage(extensionDir, stageDir, manifestPath) {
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

    const targetPath = resolveManifestPath(extensionDir, oldFile.path);
    await rm(targetPath, { force: true });
  }
}

async function writeInstallMetadata(extensionDir, metadata, latestCommit) {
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
  const oldManifest = await readLocalManifest(extensionDir);
  if (oldManifest) {
    validateManifest(oldManifest);
  }

  const repo = metadata.repo || DEFAULT_REPO;
  const stageDir = await stageManifestFiles(extensionDir, repo, latestCommit, manifest);

  try {
    for (const file of manifest.files) {
      await replaceFileFromStage(extensionDir, stageDir, file.path);
    }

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
    return {
      status: "skipped",
      message: `canvas: auto-update skipped; install metadata missing. Reinstall from ${DEFAULT_REPO} to enable self-updates.`,
    };
  }

  if (metadata.schemaVersion && metadata.schemaVersion > 1) {
    return {
      status: "skipped",
      message: "canvas: auto-update skipped; install metadata schema is newer than this extension understands.",
    };
  }

  const repo = metadata.repo || DEFAULT_REPO;
  const branch = metadata.branch || DEFAULT_BRANCH;
  const installedCommit = metadata.installedCommit;

  if (repo !== DEFAULT_REPO) {
    return {
      status: "failed",
      message: `canvas: auto-update refused unexpected source repository '${repo}'. Reinstall from ${DEFAULT_REPO}.`,
    };
  }

  if (!installedCommit || installedCommit === "unknown") {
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
      return {
        status: "current",
        message: `canvas: up to date at ${shortSha(installedCommit)}`,
      };
    }

    const lock = await acquireUpdateLock(extensionDir);
    if (!lock) {
      return {
        status: "skipped",
        message: "canvas: auto-update skipped; another Canvas update is already running.",
      };
    }

    try {
      const manifest = await fetchManifest(repo, latestCommit);
      await applyUpdate(extensionDir, metadata, latestCommit, manifest);
    } finally {
      await lock.release();
    }

    return {
      status: "updated",
      oldCommit: installedCommit,
      newCommit: latestCommit,
      message: `canvas: updated from ${shortSha(installedCommit)} to ${shortSha(latestCommit)}.`,
    };
  } catch (error) {
    return {
      status: "failed",
      message: `canvas: auto-update failed: ${error.message}`,
    };
  }
}
