# ADR-0004: 渲染器插件系统

> 状态：已接受
> 日期：2026-08-24
> 决策者：kitsch
> 参考：DSH cordis.patch.yml、Obsidian Plugin、Tauri Plugin

---

## 背景

现有 10 个渲染器硬编码在 `renderers/index.tsx` 中，新增渲染器需要修改多个文件。需要将渲染器迁移为插件体系。

---

## 决策

### 1. 插件目录结构

```
plugins/
├── csv-table/
│   ├── plugin.json              ← 插件声明
│   ├── backend/                 ← Rust Operator 实现
│   └── frontend/                ← React 组件（独立 JS bundle）
│       ├── index.tsx
│       ├── vite.config.ts
│       └── package.json         ← 依赖 @hotech/ui（workspace）
```

### 2. plugin.json 声明

```jsonc
{
  "id": "csv-table",
  "name": "CSV 表格",
  "description": "结构化 CSV 表格查看/筛选/排序",
  "version": "1.0.0",
  "icon": "Table2",

  // 渲染器声明
  "render": "csv-table",
  "module": "csv",
  "extensions": ["csv"],
  "memberDirect": true,

  // 后端
  "backend": {
    "type": "operator"           // operator = 使用 Operator 体系
  },

  // 前端
  "frontend": {
    "type": "bundle",            // bundle = 独立 JS bundle
    "entry": "frontend/index.tsx"
  }
}
```

### 3. 共享组件库（packages/hotech-ui）

```
packages/hotech-ui/
├── src/
│   ├── components/
│   │   ├── VirtualTable/        ← 表格基座
│   │   ├── TreeShell/           ← 树形基座
│   │   └── ui/                  ← shadcn/ui 组件
│   ├── lib/
│   │   ├── table-adapter.ts     ← TableData 适配器
│   │   ├── report.ts            ← Report 类型
│   │   └── generated/           ← ts-rs 生成的类型
│   ├── hooks/
│   │   ├── use-plugin-api.ts    ← PluginAPI hook
│   │   └── use-async-data.ts
│   └── api/
│       └── plugin-api.ts        ← PluginAPI 接口定义
└── package.json
```

### 4. PluginAPI 接口

```typescript
export interface PluginAPI {
  loadFile(path: string, reportRoot: string): Promise<LoadResult>;
  query(sessionId: string, params: QueryParams): Promise<QueryResult>;
  onProgress(callback: (event: ProgressEvent) => void): () => void;
  showDialog(options: DialogOptions): Promise<string | null>;
  showSaveDialog(options: SaveDialogOptions): Promise<string | null>;
  readonly mode: "plugin" | "standalone";
}
```

**三种场景统一**：
| 场景 | path | reportRoot |
|---|---|---|
| 从报告打开 | reportRoot + "/" + source.path | 报告根目录 |
| 从工具区打开 | 用户选择的文件路径 | dirname(path) |
| 从主页拖拽 | 拖入的文件路径 | dirname(path) |

### 5. 插件打包配置

```typescript
// plugins/csv-table/frontend/vite.config.ts
export default defineConfig({
  build: {
    lib: {
      entry: "index.tsx",
      formats: ["es"],
    },
    rollupOptions: {
      external: ["react", "react-dom", "@hotech/ui"],
    },
  },
});
```

### 6. 双模式兼容

插件可被宿主加载，也可独立运行：

```typescript
export function createPluginAPI(): PluginAPI {
  if (window.__HOTECH_PLUGIN_API__) {
    return { ...window.__HOTECH_PLUGIN_API__, mode: "plugin" };
  }
  return {
    mode: "standalone",
    loadFile: (path, reportRoot) => invoke("local_load_file", { path, reportRoot }),
    query: (sessionId, params) => invoke("local_query", { sessionId, ...params }),
    // ...
  };
}
```

---

## 备选方案

### A. 渲染器保持硬编码

**优势**：简单
**劣势**：不可扩展
**结论**：不采用

### B. 渲染器通过 npm 包分发

**优势**：标准 npm 生态
**劣势**：本地开发麻烦，需要发布
**结论**：不采用（现阶段用 Monorepo workspace）

### C. 渲染器通过 iframe 嵌入

**优势**：完全隔离
**劣势**：共享组件困难
**结论**：仅用于外部插件，内置插件用 bundle 模式

---

## 影响

### 正面影响

1. **可扩展**：新增渲染器只需添加插件目录
2. **可维护**：每个渲染器独立，职责清晰
3. **可复用**：共享组件库统一管理
4. **兼容性**：支持宿主加载和独立运行

### 负面影响

1. **需要重构现有 10 个渲染器**
2. **需要创建 packages/hotech-ui**
3. **需要实现 PluginAPI 和 OperatorManager**

---

## 实施计划

| 步骤 | 内容 |
|---|---|
| 1 | 创建 packages/hotech-ui，迁移共享组件 |
| 2 | 创建 PluginAPI 接口和实现 |
| 3 | 迁移第一个渲染器（csv-table）验证流程 |
| 4 | 迁移其他渲染器 |
| 5 | 更新 renderers/index.tsx 为插件注册表 |

---

## 参考

- DSH cordis.patch.yml: node_modules/@deepseek-ai/dsh-base/cordis.patch.yml
- Obsidian Plugin: https://docs.obsidian.md/Plugins/Getting+started
- Tauri Plugin: https://tauri.app/develop/plugins/
