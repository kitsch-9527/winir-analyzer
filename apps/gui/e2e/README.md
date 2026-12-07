# e2e/ — 已归档（2026-10-01）

> **状态：归档，不可运行。** `package.json` 原有的 `perf:e2e` 死脚本已删除——
> 它声明依赖 `playwright`，但该依赖从未进 `package.json`、从未安装（`.bin/playwright` 不存在），
> 脚本必挂（断链证据见 `CLAUDE.md` 技术栈表 E2E 行与 `docs/architecture-review-2026-09-14.md`）。

## 这是什么

Playwright 用例草稿（5 个 spec + tauri-mock + perf），写于依赖落地之前，从未在 CI 跑过。
`src/` 生产代码对它们**零引用**（唯一提及是 `scripts/gen-data/write-fixtures.ts` 附近注释里的
"注入 tauri-mock" 字样）。保留它们只为记录当时的测试思路，不构成可执行资产。

## 复活步骤（需要先解决 bun install）

1. 本机 `bun install` 当前崩溃（`panic: invalid enum value`，bun 1.3.5 / Win11，
   见 `.workbuddy-ai/memory/MEMORY.md`「构建/门禁环境」）——先修环境。
2. `bun add -d @playwright/test` 到 `apps/gui`（会写 lockfile，必须 install 可用后做）。
3. `bunx playwright install` 浏览器二进制。
4. 从本目录挑仍然成立的用例（渲染器在归档后有过更名/下线，`hrlog` 相关 spec 已失配），
   逐个接回 `package.json` scripts。

在此之前，本目录不参与任何门禁；不要照着这里的 spec 断言当前 UI 行为。
