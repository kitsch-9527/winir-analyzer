// ── 文件拖拽落盘（Tauri 原生 drag-drop → 绝对路径）──
//
// 为什么不用 DOM 的 drop / dataTransfer：
// `dragDropEnabled: true`（tauri.conf.json）时，Windows 上 wry 会 Revoke 掉 WebView2 子窗口的
// drop target 并注册自己的 COM IDropTarget（wry 0.55.1 src/webview2/drag_drop.rs:43-76），
// DOM 根本收不到文件拖放。官方原文：「Disabling it is required to use HTML5 drag and drop on
// the frontend on Windows」（@tauri-apps/api webview.d.ts:450-454 / tauri-utils config.rs:1943-1947）。
// 原生事件是拿到绝对路径的**唯一**途径，且置 false 也拿不到路径（DOM 只有 File.name）。
// 完整取证见 docs/superpowers/research/2026-09-20-file-drag-drop-path-research.md。
//
// ⚠️ getCurrentWindow() 与 getCurrentWebview() 在 WebviewWindow 上**都会**收到同一事件
// （Tauri 用 EventTarget::labeled → AnyLabel 派发），两个都挂会重复触发；本文件只挂 webview。

export type FileDropKind = "enter" | "over" | "drop" | "leave";

export interface FileDropPosition {
  x: number;
  y: number;
}

export interface FileDropEvent {
  kind: FileDropKind;
  /** 仅 enter/drop 非空；Windows 上来自 CF_HDROP，可能是文件也可能是目录。 */
  paths: string[];
  /** 窗口客户区物理像素；devtools 打开时可能不准，不要据此做元素级命中。 */
  position?: FileDropPosition;
}

export type FileDropHandler = (event: FileDropEvent) => void;

/**
 * 订阅原生拖拽事件，返回解绑函数（一次解绑覆盖 enter/over/drop/leave 四个事件）。
 * 非 Tauri 环境（浏览器 dev / vitest）恒等降级为 no-op，不抛错。
 */
export async function subscribeFileDrop(handler: FileDropHandler): Promise<() => void> {
  const { isTauri } = await import("@tauri-apps/api/core");
  if (!isTauri()) return () => {};

  const { getCurrentWebview } = await import("@tauri-apps/api/webview");
  return getCurrentWebview().onDragDropEvent(({ payload }) => {
    switch (payload.type) {
      case "enter":
      case "drop":
        handler({ kind: payload.type, paths: payload.paths, position: payload.position });
        return;
      case "over":
        handler({ kind: "over", paths: [], position: payload.position });
        return;
      case "leave":
        handler({ kind: "leave", paths: [] });
        return;
    }
  });
}
