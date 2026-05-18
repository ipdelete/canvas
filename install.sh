#!/usr/bin/env bash
set -euo pipefail

force=0
scope="${COPILOT_EXTENSION_SCOPE:-}"
repo="ipdelete/canvas"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --force)
      force=1
      shift
      ;;
    --scope)
      scope="${2:-}"
      shift 2
      ;;
    --scope=*)
      scope="${1#--scope=}"
      shift
      ;;
    *)
      echo "Unknown argument: $1" >&2
      exit 1
      ;;
  esac
done

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source_root="$repo_root/extensions"
temp_root=""

get_source_commit() {
  if [[ -d "$repo_root/.git" ]] && command -v git >/dev/null 2>&1; then
    if commit="$(git -C "$repo_root" rev-parse HEAD 2>/dev/null)"; then
      printf '%s' "$commit"
      return
    fi
  fi

  ref="${COPILOT_CANVAS_REF:-main}"
  if commit="$(curl -fsSL \
    -H "Accept: application/vnd.github+json" \
    -H "User-Agent: copilot-canvas-installer" \
    "https://api.github.com/repos/$repo/git/ref/heads/$ref" |
    sed -n 's/.*"sha"[[:space:]]*:[[:space:]]*"\([0-9a-f]\{40\}\)".*/\1/p' |
    head -n 1)"; then
    if [[ -n "$commit" ]]; then
      printf '%s' "$commit"
      return
    fi
  fi

  printf 'unknown'
}

is_canvas_source_root() {
  [[ -d "$1" && -f "$1/canvas/canvas-manifest.json" ]]
}

if ! is_canvas_source_root "$source_root"; then
  ref="${COPILOT_CANVAS_REF:-main}"
  temp_root="$(mktemp -d)"
  trap '[[ -n "$temp_root" ]] && rm -rf "$temp_root"' EXIT

  archive_url="https://github.com/ipdelete/canvas/archive/refs/heads/$ref.tar.gz"
  curl -fsSL "$archive_url" | tar -xz -C "$temp_root"
  extracted_root="$(find "$temp_root" -mindepth 1 -maxdepth 1 -type d | head -n 1)"
  source_root="$extracted_root/extensions"
fi

if ! is_canvas_source_root "$source_root"; then
  echo "Could not find extensions directory: $source_root" >&2
  exit 1
fi

source_commit="$(get_source_commit)"

scope="$(printf '%s' "$scope" | tr '[:upper:]' '[:lower:]')"
if [[ -z "$scope" ]]; then
  read -r -p "Install Canvas as a [U]ser-scoped extension or [R]epo-scoped extension? Default: U " choice || choice=""
  case "$choice" in
    [Rr]*) scope="repo" ;;
    *) scope="user" ;;
  esac
fi

case "$scope" in
  user)
    target_root="${COPILOT_HOME:-$HOME/.copilot}/extensions"
    echo "Installing user-scoped extension into $target_root"
    ;;
  repo)
    target_root="$PWD/.github/extensions"
    echo "Installing repo-scoped extension into $target_root"
    ;;
  *)
    echo "Invalid scope '$scope'. Use 'user' or 'repo'." >&2
    exit 1
    ;;
esac

mkdir -p "$target_root"

for source in "$source_root"/*; do
  [[ -d "$source" ]] || continue
  name="$(basename "$source")"
  target="$target_root/$name"

  if [[ -e "$target" && "$force" != "1" ]]; then
    echo "Extension '$name' already exists at $target. Re-run with --force to overwrite." >&2
    exit 1
  fi

  rm -rf "$target"
  cp -R "$source" "$target"
  cat > "$target/.canvas-install.json" <<JSON
{
  "schemaVersion": 1,
  "repo": "$repo",
  "branch": "${COPILOT_CANVAS_REF:-main}",
  "installedCommit": "$source_commit",
  "installedAt": "$(date -u +"%Y-%m-%dT%H:%M:%SZ")",
  "installScope": "$scope"
}
JSON
  echo "Installed $name -> $target"
done

echo "Restart Copilot CLI or run extensions_reload."
