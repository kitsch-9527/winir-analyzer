# apps/gui — HOTEC Analyzer 主程序

Tauri 2 桌面壳 + **React 18 + Vite** 前端 + Rust 后端（`src-tauri/`）。

> 本文件原先是 **SolidStart 脚手架自带的 README**（标题就是 `# SolidStart`），与本仓无关，已于
> 2026-09-18 替换。**技术栈、目录职责、开发约束一律以根目录 `CLAUDE.md` 为准**——
> 本文件只列最常用命令，不复制那些会漂移的内容。

## 常用命令（在 `apps/gui/` 下执行）

| 命令 | 作用 |
|---|---|
| `bun run dev` | 只起 Vite 前端（浏览器里调 UI） |
| `bun run tauri dev` | 起完整桌面应用（Vite + Rust 壳） |
| `bun run tauri dev -- --path <绝对路径>` | 启动时直接打开某个证据包 |
| `bun run build` | `tsc --noEmit && vite build` |
| `bun run lint` | eslint（含 C4 的 `no-restricted-imports`） |
| `bun vitest run` | 单元 / 渲染测试 |
| `bun run check:ddd` | 完整门禁：lint + vitest + render-verify cargo test（**从仓库根跑更好**） |

## 相关文档

- 根 `CLAUDE.md` —— 开发规范 / 仓库结构 / 技术栈（权威）
- `PHILOSOPHY.md` —— 工程理念 ｜ `CONTEXT.md` —— 术语 ｜ `docs/constraints.md` —— C1-C8
