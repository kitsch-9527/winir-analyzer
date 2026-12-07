_default:
    @just --list

run script:
    cd apps/{{ script }} && bun run {{ script }}

build-cli:
    cd apps/cli && cargo build --release

# Linux: AppImage needs linuxdeploy (often fails on Arch without fuse2 / correct tooling).
# `tauri.linux.conf.json` skips AppImage; for AppImage see https://v2.tauri.app/distribute/appimage/
# then e.g. `cd apps/gui && bunx tauri bundle -b appimage` (with release binary already built).
build-gui:
    cd apps/gui && bunx tauri build

# Single-file release build of the GUI app: standalone self-contained exe, no
# installers. Extra args: --bundle, --target <triple>, --runner <cmd>, or
# `-- <tauri args>` (e.g. just release-gui -- -v).
release-gui *extra:
    bash scripts/build-release.sh {{ extra }}

run-cli:
    cd apps/cli && bun run

run-gui:
    cd apps/gui && bun run tauri dev

dev app:
    cd apps/{{ app }} && bun run dev

# Windows x64 (MSVC) cross-build from Linux/macOS via cargo-xwin / xwin SDK.
# Prereqs: rustup target add x86_64-pc-windows-msvc; cargo install --locked cargo-xwin
# Optional: nsis (bundler), clang if crates compile C/C++ during build.
# Extra CLI args: just build-gui-windows -- -v
build-gui-windows *extra:
    cd apps/gui && bunx tauri build --runner cargo-xwin --target x86_64-pc-windows-msvc {{ extra }}
