import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import path from "node:path";

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      "~": path.resolve(__dirname, "src"),
      // @hotech-ui（插件包）独立模式引用 @tauri-apps；bun 只提升到 apps/gui 私有 node_modules，
      // 这里显式指过去以便 packages/ 下的插件源码可被 vitest 解析。
      "@tauri-apps/api": path.resolve(__dirname, "node_modules/@tauri-apps/api"),
      "@tauri-apps/plugin-dialog": path.resolve(__dirname, "node_modules/@tauri-apps/plugin-dialog"),
    },
  },
  test: {
    environment: "happy-dom",
    globals: true,
    setupFiles: ["./src/test-setup.ts"],
    include: ["src/**/*.test.{ts,tsx}"],
    coverage: {
      provider: "v8",
      reporter: ["text"],
      // 覆盖率棘轮（PHILOSOPHY.md「本仓自有机制」）：只许升、不许降。
      // 基线 = 2026-10-02 实测（stmts/lines 30.69、branch 25.62、funcs 8.08）向下取整。
      // 允许的修改方向只有调高；出现红线说明覆盖率倒退，修测试而不是调低阈值。
      thresholds: {
        statements: 30,
        branches: 25,
        functions: 8,
        lines: 30,
      },
    },
  },
});
