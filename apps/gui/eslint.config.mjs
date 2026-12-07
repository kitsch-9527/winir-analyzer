import js from "@eslint/js";
import tseslint from "typescript-eslint";
import reactHooks from "eslint-plugin-react-hooks";

export default tseslint.config(
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    ignores: [
      "dist/",
      "src-tauri/",
      "node_modules/",
      "**/*.config.*",
    ],
  },
  {
    plugins: {
      "react-hooks": reactHooks,
    },
    rules: {
      "react-hooks/rules-of-hooks": "error",
      "react-hooks/exhaustive-deps": "warn",
      "@typescript-eslint/no-unused-vars": ["error", {
        argsIgnorePattern: "^_",
        varsIgnorePattern: "^_",
      }],
    },
  },
  // ── 全局状态门禁（C2）──
  // createContext 只允许既有 3 处局部 Provider（白名单见文件末尾，排在本块与渲染器块之后）；
  // 前端唯一的"全局状态"仍是 URL search params。新增命中即红——确需新增时写明
  // 「局部 Provider、非全局状态」并进白名单，评审可见。
  // 注意 flat config 同规则后块覆盖前块：渲染器块因此也带全 createContext 选择器（见下）。
  {
    files: ["src/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector: "CallExpression[callee.name='createContext']",
          message:
            "C2 全局状态禁令：禁止新增 createContext。既有 3 处局部 Provider 在白名单（eslint.config.mjs 末尾）；确需新增须为局部 Provider 并在白名单附理由。",
        },
        {
          selector: "CallExpression[callee.property.name='createContext']",
          message:
            "C2 全局状态禁令：禁止新增 React.createContext（同上）。",
        },
      ],
    },
  },
  // ── 渲染器契约门禁（C4）──
  // 渲染器只吃宿主传入的 `{ source, reportRoot }`：不调 Tauri、不接管壳/导航、不自己弹文件框。
  // 选源文件与返回按钮归 routes/（数据页 MemberViewToolbar / 工具区 ToolScaffold）。
  {
    files: ["src/renderers/**/*.tsx", "src/renderers/**/*.ts"],
    // 测试可用 MemoryRouter 等壳工具；门禁只约束产品代码。
    ignores: ["src/renderers/**/*.test.ts", "src/renderers/**/*.test.tsx"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["@tauri-apps/*"],
              message:
                "Renderer 禁止调用 Tauri API。将 invoke 移到 pipelines/ 中，通过 props 传递数据。",
            },
            {
              group: ["react-router-dom", "react-router"],
              message:
                "Renderer 不接管壳/导航（返回、跳转）。壳归 routes/（DataPage / ToolScaffold）。",
            },
            {
              group: ["~/lib/dialog"],
              message:
                "Renderer 不自己弹文件框。源文件由宿主选择，渲染器只渲染 props 的 { source, reportRoot }。",
            },
            {
              group: ["~/lib/file-drop", "~/hooks/use-file-drop"],
              message:
                "Renderer 不自己接管拖拽落盘（窗口级监听挂在宿主，渲染器再挂一次会重复触发）。文件身份归宿主。",
            },
          ],
        },
      ],
      "no-restricted-syntax": [
        "error",
        {
          selector: "JSXAttribute[name.name='type'][value.value='file']",
          message:
            "Renderer 不自己弹文件框（<input type=\"file\">）。源文件由宿主选择，渲染器只渲染 props。",
        },
        {
          selector: "CallExpression[callee.name='createContext']",
          message:
            "C2 全局状态禁令（渲染器同样适用）：禁止新增 createContext。reg-view 的既有局部 Provider 在白名单。",
        },
        {
          selector: "CallExpression[callee.property.name='createContext']",
          message:
            "C2 全局状态禁令（渲染器同样适用）：禁止新增 React.createContext。",
        },
      ],
    },
  },
  // ── C2 白名单（置于最后：flat config 后块覆盖前块，只摘 createContext 禁令）──
  // 3 处既有局部 Provider（2026-10-01 实测与 docs/constraints.md C2 一致）：
  {
    // 组件库两处：非渲染器，无需保留其他 no-restricted-syntax 选择器 → 整条关。
    files: [
      "src/components/sidebar/file-tree.tsx",
      "src/components/ui/sidebar.tsx",
    ],
    rules: { "no-restricted-syntax": "off" },
  },
  {
    // reg-view 是渲染器文件：保留 C4 的 input-file 禁令，只摘 createContext 禁令。
    files: ["src/renderers/reg-view/index.tsx"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector: "JSXAttribute[name.name='type'][value.value='file']",
          message:
            "Renderer 不自己弹文件框（<input type=\"file\">）。源文件由宿主选择，渲染器只渲染 props。",
        },
      ],
    },
  },
  // 注：plugins/** 的「禁直调 @tauri-apps」（ADR-0004 §6）门禁不在 eslint——ESLint 10
  // 拒绝枚举配置目录之外的文件，而 plugins/ 在 apps/gui 之外；该门禁由
  // `src/lib/plugin-registry.test.ts` 的文件扫描测试承担（与本仓 KNOWN_RENDERERS /
  // C5 白名单同为"测试即门禁"形态）。
);
