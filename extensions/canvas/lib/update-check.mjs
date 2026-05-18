import { readFile } from "node:fs/promises";
import { join } from "node:path";

const DEFAULT_REPO = "ipdelete/canvas";
const DEFAULT_BRANCH = "main";
const METADATA_FILE = ".canvas-install.json";

async function readInstallMetadata(extensionDir) {
  const metadataPath = join(extensionDir, METADATA_FILE);
  const raw = await readFile(metadataPath, "utf8");
  return JSON.parse(raw);
}

async function fetchLatestCommit(repo, branch) {
  const response = await fetch(`https://api.github.com/repos/${repo}/git/ref/heads/${branch}`, {
    headers: {
      Accept: "application/vnd.github+json",
      "User-Agent": "copilot-canvas-extension",
    },
  });

  if (!response.ok) {
    throw new Error(`GitHub returned ${response.status} ${response.statusText}`);
  }

  const ref = await response.json();
  return ref?.object?.sha;
}

function shortSha(sha) {
  return typeof sha === "string" ? sha.slice(0, 7) : "unknown";
}

export async function checkForCanvasUpdate(extensionDir, log = console.error) {
  let metadata;
  try {
    metadata = await readInstallMetadata(extensionDir);
  } catch (error) {
    log(`canvas: update check skipped; install metadata missing. Reinstall from ${DEFAULT_REPO} to enable update checks.`);
    return;
  }

  const repo = metadata.repo || DEFAULT_REPO;
  const branch = metadata.branch || DEFAULT_BRANCH;
  const installedCommit = metadata.installedCommit;

  if (!installedCommit || installedCommit === "unknown") {
    log(`canvas: update check skipped; installed commit is unknown. Reinstall from ${repo} to refresh metadata.`);
    return;
  }

  try {
    const latestCommit = await fetchLatestCommit(repo, branch);
    if (!latestCommit) {
      throw new Error("GitHub response did not include a commit SHA");
    }

    if (latestCommit !== installedCommit) {
      log(`canvas: update available (${shortSha(installedCommit)} -> ${shortSha(latestCommit)}). Re-run the Canvas installer from https://github.com/${repo}.`);
      return;
    }

    log(`canvas: up to date at ${shortSha(installedCommit)}`);
  } catch (error) {
    log(`canvas: update check failed: ${error.message}`);
  }
}
