// ── 会话级「上次规则目录」记忆 ──
// 工具区每换一个文件就按 ?path= 整体重挂渲染器（tool-scaffold 的 key），
// React 状态跨不过去；「同一会话内打开多个 EVTX 不必重选规则目录」只能落在模块级。
// 作用域 = 本次 webview 会话：不持久化，重启即空（跨启动记忆已拍板否掉，2026-10-04）。

let lastRulesDir = "";

export function getLastRulesDir(): string {
  return lastRulesDir;
}

export function setLastRulesDir(dir: string): void {
  lastRulesDir = dir;
}
