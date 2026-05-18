#!/usr/bin/env bash
set -euo pipefail

force=0
if [[ "${1:-}" == "--force" ]]; then
  force=1
fi

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source_root="$repo_root/extensions"
target_root="${COPILOT_HOME:-$HOME/.copilot}/extensions"
temp_root=""

if [[ ! -d "$source_root" ]]; then
  ref="${COPILOT_CANVAS_REF:-main}"
  temp_root="$(mktemp -d)"
  trap '[[ -n "$temp_root" ]] && rm -rf "$temp_root"' EXIT

  archive_url="https://github.com/ipdelete/canvas/archive/refs/heads/$ref.tar.gz"
  curl -fsSL "$archive_url" | tar -xz -C "$temp_root"
  extracted_root="$(find "$temp_root" -mindepth 1 -maxdepth 1 -type d | head -n 1)"
  source_root="$extracted_root/extensions"
fi

if [[ ! -d "$source_root" ]]; then
  echo "Could not find extensions directory: $source_root" >&2
  exit 1
fi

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
  echo "Installed $name -> $target"
done

echo "Restart Copilot CLI or run extensions_reload."
