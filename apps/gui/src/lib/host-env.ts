// ── 宿主环境查询（只读能力位；不是取数，故不放 pipelines/）──
//
// 唯一用途：Windows 上以**管理员**（High MIC）运行时，UIPI 会拦掉资源管理器（Medium）→ 本进程的
// 窗口消息，而拖放正是靠窗口消息实现的：表现为整窗口「禁止」光标，且**一个 drop 事件都不会送达**
// （DOM 的 drop 与 Tauri 原生 onDragDropEvent 都不触发）。前端据此给出可执行的提示。
//
// 微软结论（一手）：「The bottom line is that drag and drop from Windows Explorer will not work if
// your application is elevated」，并明确不建议用 ChangeWindowMessageFilterEx 放开。
// https://learn.microsoft.com/en-us/archive/blogs/patricka/q-why-doesnt-drag-and-drop-work-when-my-application-is-running-elevated-a-mandatory-integrity-control-and-uipi

/**
 * 本进程是否以提升权限运行。
 * 非 Tauri 环境（浏览器 dev / vitest）或命令失败 → `false`（宁可少提示，不要误报）。
 */
export async function isElevated(): Promise<boolean> {
  try {
    const { invoke, isTauri } = await import("@tauri-apps/api/core");
    if (!isTauri()) return false;
    return (await invoke<boolean>("is_elevated")) === true;
  } catch {
    return false;
  }
}
