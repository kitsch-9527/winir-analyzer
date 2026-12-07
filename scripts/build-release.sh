#!/usr/bin/env bash
# Single-file release build for the Tauri GUI app.
#
# Default builds the standalone release executable only (--no-bundle): the
# frontend (tsc + vite) is rebuilt via tauri's beforeBuildCommand and embedded
# into the binary, so the produced exe is self-contained and runs without an
# installer or any runtime dependency.
#
# Usage:
#   scripts/build-release.sh                     # native single-file build
#   scripts/build-release.sh --bundle            # also produce installers
#   scripts/build-release.sh --target <triple>   # cross-compile (e.g. x86_64-pc-windows-msvc)
#   scripts/build-release.sh --runner <cmd>      # cargo runner for cross builds (e.g. cargo-xwin)
#   scripts/build-release.sh -- <tauri args>     # forward extra args to `tauri build`
#
# Works on Windows (Git Bash / MSYS), Linux and macOS. Requires bun.

set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
app_dir="$root/apps/gui"
target_dir="src-tauri/target/release"
target_triple=""
runner=""
bundle=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --bundle)
      bundle=1
      shift
      ;;
    --target)
      target_triple="${2:?--target needs a triple}"
      target_dir="src-tauri/target/$target_triple/release"
      shift 2
      ;;
    --runner)
      runner="${2:?--runner needs a command}"
      shift 2
      ;;
    --)
      shift
      break
      ;;
    *)
      echo "unknown option: $1 (use -- to forward args to tauri build)" >&2
      exit 2
      ;;
  esac
done

cd "$app_dir"

cmd=(bunx tauri build)
if [[ "$bundle" -eq 0 ]]; then
  cmd+=(--no-bundle)
fi
if [[ -n "$target_triple" ]]; then
  cmd+=(--target "$target_triple")
fi
if [[ -n "$runner" ]]; then
  cmd+=(--runner "$runner")
fi
cmd+=("$@")

echo "+ ${cmd[*]}"
"${cmd[@]}"

exe_name="$(bun -e 'process.stdout.write(require("./src-tauri/tauri.conf.json").productName)')"
is_windows=0
case "$(uname -s)" in
  MINGW* | MSYS* | CYGWIN*) is_windows=1 ;;
esac
if [[ -n "$target_triple" ]]; then
  case "$target_triple" in
    *windows*) is_windows=1 ;;
    *) is_windows=0 ;;
  esac
fi
if [[ "$is_windows" -eq 1 ]]; then
  exe_name="$exe_name.exe"
fi

artifact="$app_dir/$target_dir/$exe_name"
if [[ ! -f "$artifact" ]]; then
  echo "build finished but artifact not found: $artifact" >&2
  exit 1
fi

size="$(du -h "$artifact" | cut -f1)"
echo "Built: $artifact ($size)"
