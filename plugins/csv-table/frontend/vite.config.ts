import path from "node:path";
import type { UserConfig } from "vite";

// ADR-0004 §5：插件前端独立 ES bundle（plugin.json 的 frontend.type = "bundle"）。
//
// ⚠️ 本配置由宿主工具链调用（apps/gui 的 `bun run build:plugin-csv-table`）：
// plugins/ 不在 bun workspace 内，插件目录解析不到 vite 包——所以这里**只做类型导入**
// （defineConfig 是运行时导入，会被转译保留，导致配置加载即 ERR_MODULE_NOT_FOUND）。
// root 锚定插件目录，entry/outDir 不随调用方的 cwd 漂移。
//
// external 清单 = 宿主单例契约：react 双实例会打断 hooks；@hotech/ui 与 @tauri-apps
// 由宿主提供（独立 dev 模式由 createPluginAPI 注入）。@hotech/ui 源码经 workspace
// 相对路径解析。

const config: UserConfig = {
  root: __dirname,
  resolve: {
    alias: {
      "@hotech/ui": path.resolve(__dirname, "../../../packages/hotech-ui/src"),
    },
  },
  build: {
    lib: {
      entry: path.resolve(__dirname, "index.tsx"),
      formats: ["es"],
      fileName: () => "csv-table-plugin.js",
    },
    rollupOptions: {
      external: [
        "react",
        "react-dom",
        "react-dom/client",
        "@hotech/ui",
        /^@hotech\/ui\//,
        /^@tauri-apps\//,
      ],
    },
    outDir: "dist",
    emptyOutDir: true,
  },
};

export default config;
