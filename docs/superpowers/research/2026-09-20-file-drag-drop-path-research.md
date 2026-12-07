# 文件拖拽 → 路径识别 → 加载 实现调研

> 日期: 2026-09-20
> 状态: 调研完成 → **已实现并过门禁**（落点/偏差/验证见 §9；剩余为必须人工做的真机验收）
> 范围: `apps/gui`（Tauri 2 壳 + React 前端）Windows 桌面端
> 一手来源: 本机已安装的 `@tauri-apps/api@2.11.0`、`tauri@2.11.5`、`tauri-runtime@2.11.3`、
> `tauri-runtime-wry@2.11.4`、`tauri-utils@2.9.3`、`wry@0.55.1`（版本取自
> `apps/gui/src-tauri/Cargo.lock` 与 `apps/gui/node_modules/@tauri-apps/api/package.json`）

---

## 0. 结论摘要（TL;DR）

1. **唯一能拿到绝对路径的途径是 Tauri 的原生拖拽事件**
   （`getCurrentWebview().onDragDropEvent()` 或 `getCurrentWindow().onDragDropEvent()`），
   不是 DOM 的 `drop`/`dataTransfer.files`。payload 里直接给 `paths: string[]`。
2. **必须保持 `dragDropEnabled: true`**（现状即是）。官方原文：置 true 时在 Windows 上 HTML5
   拖拽被原生接管；置 false 能恢复 HTML5 拖拽但**拿不到路径**（DOM 只有文件名）。
3. **现有 `TauriOverlay` 的"拖拽"是假实现**：它读 `(file as PosixFile).path`——那是 Electron 的
   行为，Tauri 从不给 DOM `File` 注入 `path`。而它的两个单测（`TauriOverlay.test.tsx:48-90`）
   用 `fireEvent.drop` 手搓 `dataTransfer`，把这个不存在的路径喂进了断言，**测试全绿但功能不可用**。
4. Windows 上四个事件（enter/over/drop/leave）**全部可用**且带坐标：wry 0.55.1 在窗口的
   子 HWND 上注册了 COM `IDropTarget`，从 `CF_HDROP` 取 `DragQueryFileW` 文件名列表——
   这正是"HTML5 拖拽在 Windows 上被接管"的**机制**（它 `RevokeDragDrop` 掉了 WebView2 子窗口原来的 drop target）。
5. 推荐落地形态：**新增 `lib/file-drop.ts`（IO 接缝）+ `hooks/use-file-drop.ts`（React 生命周期）**，
   在**宿主**（`routes/index`、`routes/tools/tool-scaffold.tsx`）挂载；文件身份写进 URL 查询参数
   （`/tools/:id?path=…`），与 `/data?root=…` 同构。渲染器**零改动**（C4 门禁不动）。
6. 顺手暴露的两个既有问题：`.7z`/`.rar` 全链路只支持 `.zip`
   （`decompress.rs:18-25` 明确拒绝），UI 文案与对话框过滤器在过度承诺；
   `lib/path.ts` 的 `dirname`/`fileName` **零单测**（只有 `joinAbs` 有）。

---

## 1. 目标与非目标

**目标**：把"用户从资源管理器拖文件/文件夹到窗口"变成一条可预测的加载链路——

```
OS 拖入 → Tauri 原生事件(paths[]) → 壳判定(归档/目录/单文件) → 载入 → 渲染
```

**非目标**：拖拽排序、拖入即插入到某个面板位置（原生事件是**窗口级**的，没有"拖到了哪个 DOM 元素"，
只有坐标，要做元素级命中需自己 hit-test）；拖入富文本；跨窗口拖拽。

---

## 2. 现状盘点（代码事实）

### 2.1 三条"打开"入口

| 入口 | 代码 | 产物 |
|---|---|---|
| 首页 / 启动参数 | `components/TauriOverlay.tsx` | `invoke("load_archive",{path})` → `navigate("/data?root=…")` |
| 工具区单文件 | `routes/tools/tool-scaffold.tsx::ToolScaffold` | `pickFile()` → `dirname/basename` → `{reportRoot, path}` → `resolveRenderer` |
| 工具区「树」 | `routes/tools/tree.tsx::TreeTool` | `<input type="file">` + `FileReader`（**故意**走浏览器路径，不需要绝对路径） |

### 2.2 现有拖拽代码的全部落点

| 位置 | 内容 | 判定 |
|---|---|---|
| `tauri.conf.json:18` | `"dragDropEnabled": true` | ✅ 正确且必须保留 |
| `TauriOverlay.tsx:11-32` | `PosixFile.path` / `getFilePath()` | ❌ Electron 遗留，Tauri 无此字段 |
| `TauriOverlay.tsx:149-174` | `onDragOver/onDrop` → `dataTransfer.files` | ❌ Windows 上不会收到文件拖放 |
| `TauriOverlay.test.tsx:48-90` | 两个 `fireEvent.drop` 单测 | ❌ 假绿（手搓 dataTransfer） |
| `TauriOverlay.tsx:241-245` | `dragOver` 高亮态 | ⚠️ 随 DOM 事件一起废掉，需改挂原生 enter/leave |

产品代码里**再没有**其它 HTML5 拖拽：`FileTree` 用了 react-arborist 但显式 `disableDrag`/`disableDrop`
（`components/sidebar/file-tree.tsx:282-283`），`VirtualTable` 无 `draggable`/`onDragStart` 命中。
→ 当前不存在"原生接管 vs 页内 HTML5 拖拽"的正面冲突。

### 2.3 上下游契约（实现时不要改的部分）

- `operator_load_file(path, report_root, module?)`：`path` 是**相对 `reportRoot`** 的路径，
  `reportRoot` 是绝对目录（`operator_manager.rs:68-105`；`pipelines/operator-source.ts:63-67`）。
  → 拖入绝对路径 `P` 的拆解 = `reportRoot = dirname(P)`、`path = fileName(P)`。
- `load_archive(path)`：**目录**（需含 `report.json`）与 **zip 文件**都收
  （`archive_service.rs:10-24`），错误信息已经很明确（`目录中未找到 report.json: …`）。
- 扩展名 → 渲染器的优先级唯一事实源是 `renderers/index.tsx:141-150::memberRender`
  （按 `renderers.json` 数组顺序取首个 `memberDirect` 命中，无命中回落 `text-view`）。
- ADR-0004 §4 已预告过这条链路：「从主页拖拽 → `path` = 拖入的文件路径、`reportRoot` = `dirname(path)`」
  （`docs/adr/0004-renderer-plugin-system.md:94-99`），本方案与该决策一致。

---

## 3. 一手事实（Tauri 2.11 / wry 0.55.1）

### 3.1 JS 事件契约

```ts
// apps/gui/node_modules/@tauri-apps/api/webview.d.ts:21-35
type DragDropEvent =
  | { type: 'enter';  paths: string[]; position: PhysicalPosition }
  | { type: 'over';                    position: PhysicalPosition }
  | { type: 'drop';   paths: string[]; position: PhysicalPosition }
  | { type: 'leave' };

// :413
onDragDropEvent(handler: EventCallback<DragDropEvent>): Promise<UnlistenFn>;
```

- 一次 `onDragDropEvent()` 内部订阅 **4 个**事件（`tauri://drag-enter` / `drag-over` /
  `drag-drop` / `drag-leave`），只返回**一个** `unlisten` 把它们全解绑
  （`webview.js:548-580`；事件名 `event.js:29-32`；Rust 侧常量 `tauri-2.11.5/src/manager/window.rs:36-39`）。
- 只有 `enter`/`drop` 带 `paths`；`over`/`leave` 不带。
- **`getCurrentWindow()` 与 `getCurrentWebview()` 都能收**：本应用是 `WebviewWindow`
  （`tauri.conf.json` 的 `app.windows[]`），tauri-runtime-wry 对 `WebviewKind::WindowContent`
  走 `SynthesizedWindowEvent::DragDrop`（`tauri-runtime-wry-2.11.4/src/lib.rs:4888-4892`），
  再由 `manager/window.rs:205-214` 用 `EventTarget::labeled(label)` 派发，而
  `labeled() = AnyLabel`（`tauri-2.11.5/src/event/mod.rs:66-73`）**匹配同 label 的任意目标**
  → window / webview / webviewWindow 三种监听都收到。
  ⚠️ **因此两个都挂会重复触发两次**，实现里只允许挂一个。
- 官方注意：**开着 devtools 时 `position` 可能不准**，要准就得 detach
  （`webview.d.ts:407-408`）。→ 别把交互逻辑押在坐标上。

### 3.2 `dragDropEnabled` 的真实语义

| 出处 | 原文 |
|---|---|
| `tauri-utils-2.9.3/src/config.rs:1943-1947` | `Whether the drag and drop is enabled or not on the webview. By default it is enabled.` / `Disabling it is required to use HTML5 drag and drop on the frontend on Windows.` |
| `@tauri-apps/api/webview.d.ts:450-454` | 同上（JS 侧镜像） |

推论（本仓必须遵守）：

| 配置 | Windows 上 DOM `drop` 能拿到文件吗 | 能拿到绝对路径吗 |
|---|---|---|
| `true`（现状） | 否（被原生接管） | ✅ 原生事件的 `paths` |
| `false` | 是 | ❌ 只有 `File.name`，**没有**任何路径 |

→ **保持 `true`，删掉所有 DOM 拖拽实现**，不要试图两者兼得。
→ 副作用（要写进 ADR/约束意识里）：只要 `dragDropEnabled: true`，**未来任何页内 HTML5 拖拽
（列宽拖动之外的"拖动排序/拖动移动节点"）在 Windows 上也会一起失效**。目前无此类功能，
react-arborist 已 `disableDrag`。

### 3.3 Windows 上的实现机制（为什么 DOM 拿不到、原生为什么可信）

- `wry-0.55.1/src/webview2/drag_drop.rs:43-76`：`DragDropController::new` 对 webview 容器
  `EnumChildWindows` 枚举子窗口，逐个 `RevokeDragDrop(hwnd)` 后 `RegisterDragDrop(hwnd, target)`
  ——源码注释即 `// Enumerate child windows to find the WebView2 "window" and override!`。
  **这就是 HTML5 拖拽在 Windows 上被接管的确切位置**。
- `:158-250`：实现 `IDropTarget` 的四个方法，全部支持；坐标经 `ScreenToClient` 转成窗口客户区坐标。
- `:169-247`：`enter_is_valid` 门控——`DragEnter` 若取不到 `CF_HDROP`（即**不是文件系统对象**，
  例如从浏览器拖一段文字）则置 false，**后续 over/leave/drop 一律不再发出任何事件**。
  → "拖文字没反应"是设计行为，不是 bug；对应上游 issue
  [tauri-apps/tauri#14055](https://github.com/tauri-apps/tauri/issues/14055)（"Cannot handle both file paths
  and text/plain drops when dragDropEnabled is true"）。
- `:97-154`：路径来自 `CF_HDROP` + `DragQueryFileW`，逐项 `OsString::from_wide` →
  **超长路径（>MAX_PATH）也支持**（源码注释明说不再用固定 `MAX_PATH` 缓冲）。
- 跨平台一致性：Linux(`webkitgtk/drag_drop.rs:83-129`) 与 macOS(`wkwebview/drag_drop.rs:45-100`)
  同样四个事件齐全。→ 不写 `cfg(windows)` 分支。
- **拖文件夹**：`CF_HDROP` 给的就是目录路径，与文件无差别；判定归前端/Rust 的 `is_dir()`。
- **额外好处（安全）**：`drop` 时 Tauri 自动把路径加入 fs scope——
  `manager/window.rs:232-240` 对 WebviewWindow 走 `scopes.allow_directory(path, true)`（递归）
  或 `allow_file(path)`（webview 非窗口态在 `manager/webview.rs:721-728`，目录非递归）。
  → 即便将来收紧 `capabilities/default.json` 的 `fs:scope`，**刚拖入的路径仍然可读**。
- 权限：监听走 `core:event`，现已在 `capabilities/default.json:9` 授了 `core:event:default`；
  生产代码里已有同路径先例（`components/evtx-progress.tsx:3,24` 用 `listen`）。**无需新增任何 permission**。
- 平台声明差异（可无视）：`tauri::WindowEvent::DragDrop` 的文档注释写 `Linux: Not supported`
  （`tauri-2.11.5/src/app.rs:148-150`），但 wry 0.55.1 的 webkitgtk 实现是齐的。
  本仓只发 Windows，无影响；若将来跨平台，需实测再写结论。

---

## 4. 设计（推荐方案）

### 4.1 分层与落点（严格贴合 C4 / C7）

```
lib/file-drop.ts         ← 唯一的新增 IO 接缝：原生事件 → 归一化 payload（懒 import + 非 Tauri 降级）
hooks/use-file-drop.ts   ← React 生命周期：订阅/解绑、StrictMode 竞态、拖拽 hover 态
routes/index.tsx         ← 首页判定：归档/目录 → load_archive；单文件 → 跳对应工具页
routes/tools/tool-scaffold.tsx ← 工具页判定：接收拖入文件并替换当前文件
renderers/**             ← 零改动（必须）
```

新增 IO 接缝放 `lib/` 而非 `pipelines/` 的理由：它不是"取数据源内容"（不 invoke 任何取数命令），
与 `lib/dialog.ts`（同样是 shell 用的原生能力、同样懒 import 降级）同类。
C4 门禁只限制 `src/renderers/**`，本方案不触碰该目录，`bun run lint` 不受影响。

### 4.2 `apps/gui/src/lib/file-drop.ts`（新增）

```ts
// ── 文件拖拽（Tauri 原生 drag-drop → 绝对路径）──
// dragDropEnabled=true 时 Windows 上 DOM 收不到文件拖放（见
// @tauri-apps/api/webview.d.ts:450-454、wry webview2/drag_drop.rs:43-76）。
// 原生事件是拿到绝对路径的唯一途径；非 Tauri 环境（浏览器 dev / vitest）恒等降级。
// ⚠️ getCurrentWindow()/getCurrentWebview() 同 label 都收，**只允许挂一个**（否则双触发）。

export type FileDropKind = "enter" | "over" | "drop" | "leave";

export interface FileDropEvent {
  kind: FileDropKind;
  /** 仅 enter/drop 非空；Windows 上来自 CF_HDROP，含文件夹。 */
  paths: string[];
  /** 窗口客户区物理像素；devtools 打开时可能不准。 */
  position?: { x: number; y: number };
}

export type FileDropHandler = (event: FileDropEvent) => void;

/** 订阅原生拖拽事件；返回解绑函数。非 Tauri 环境返回 no-op（不抛错）。 */
export async function subscribeFileDrop(handler: FileDropHandler): Promise<() => void> {
  const { isTauri } = await import("@tauri-apps/api/core");
  if (!isTauri()) return () => {};
  const { getCurrentWebview } = await import("@tauri-apps/api/webview");
  return getCurrentWebview().onDragDropEvent(({ payload }) => {
    switch (payload.type) {
      case "enter":
      case "drop":  return handler({ kind: payload.type, paths: payload.paths, position: payload.position });
      case "over":  return handler({ kind: "over", paths: [], position: payload.position });
      case "leave": return handler({ kind: "leave", paths: [] });
    }
  });
}
```

`isTauri()` 由 `@tauri-apps/api/core` 导出（`core.d.ts:191`），实现是 `!!globalThis.isTauri`（`core.js:278-281`），
而 Tauri 在**主 frame** 注入的第一段初始化脚本就是 `Object.defineProperty(window, 'isTauri', { value: true })`
（`tauri-2.11.5/src/manager/webview.rs:166-181`）——因此这个判断可靠，且子 frame 天然为 false。
比 `try/catch` 包 `getCurrentWebview()` 更直白：浏览器 dev 下模块能 import 成功但调用会抛，
必须用 `isTauri()` 挡在调用之前。

### 4.3 `apps/gui/src/hooks/use-file-drop.ts`（新增）

```ts
import { useEffect, useRef, useState } from "react";
import { subscribeFileDrop, type FileDropEvent } from "~/lib/file-drop";

export interface UseFileDropOptions {
  /** 只关心落盘瞬间：enter/drop 给 paths，over/leave 只给坐标/无。 */
  onDrop: (paths: string[], position?: { x: number; y: number }) => void;
  /** 拖拽悬停态（给 UI 高亮用）。只在 enter/leave 变化，over 不触发 setState。 */
  onDragActiveChange?: (active: boolean) => void;
}

export function useFileDrop({ onDrop, onDragActiveChange }: UseFileDropOptions): boolean {
  const [dragActive, setDragActive] = useState(false);
  const handlerRef = useRef<(e: FileDropEvent) => void>(() => {});

  handlerRef.current = (e) => {
    if (e.kind === "enter") { onDragActiveChange?.(true); return; }
    if (e.kind === "leave") { onDragActiveChange?.(false); return; }
    if (e.kind === "over") return;                 // 高频，禁止 setState
    onDragActiveChange?.(false);
    if (e.paths.length > 0) onDrop(e.paths, e.position);
  };

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    subscribeFileDrop((e) => handlerRef.current(e)).then((fn) => {
      // StrictMode 双挂载 / 卸载后才 resolve 的竞态：resolve 晚到就地解绑
      if (disposed) fn(); else unlisten = fn;
    });
    return () => { disposed = true; unlisten?.(); };
  }, []);

  return dragActive;
}
```

三个必须点：
1. `handlerRef` 模式 → 订阅只建一次（`deps=[]`），回调读最新闭包，避免每次重渲染反复订阅/解绑。
2. `disposed` 标志 → 覆盖 `main.tsx:7-9` `<StrictMode>` 的双挂载与"promise 晚于卸载 resolve"。
   （现成反例：`components/evtx-progress.tsx:52` 的 `unlisten.then((fn) => fn())` 在卸载后到达会漏解绑。）
3. `over` 直接 return → 拖拽悬停期间 `over` 会以每帧级频率触发，任何 `setState` 都会把主线程拖垮。

### 4.4 首页判定：`routes/index.tsx` + `TauriOverlay`

```ts
// TauriOverlay 内的落盘处理（伪码）
const handleDrop = (paths: string[]) => {
  if (paths.length > 1) return setError("一次只能拖入一个文件或文件夹");
  const p = paths[0];
  if (isArchiveOrDirCandidate(p)) return loadArchive(p);   // 走 load_archive（zip / 含 report.json 的目录）
  const render = memberRender({ path: p });                // 唯一事实源，含 text-view 兜底
  const tool = RENDERER_TOOL_DEFS.find((d) => d.render === render);
  if (!tool) return setError(`无法识别该文件类型：${fileName(p)}`);
  navigate(`/tools/${tool.id}?path=${encodeURIComponent(p)}`);
};
```

- **归档/目录的判定**：由**后端**判更可靠（`load_archive` 已经区分 file/dir 并给出中文错误），
  前端只需区分"该送 archive 还是该送 renderer"。建议规则：
  `.zip` → `load_archive`；无扩展名或扩展名不在渲染器表里 → 先当目录试 `load_archive`
  （目录没有扩展名）；`.7z`/`.rar` → **明确报"当前仅支持 .zip"**（见 §7）。
  ❌ 现状文案 `Drag and drop a .zip, .7z, or .rar`（`TauriOverlay.tsx:215`）与
  `pickFileOrDir` 的 filter `["zip","7z","rar"]`（`:52`）需一起收窄到 `zip`。
- 判定逻辑抽成**纯函数**放 `lib/`（例如 `resolveDropTarget(path) → {kind:"archive"|"tool", toolId?}`），
  这样是 Domain 层纯函数，**必须带单测**（CLAUDE.md 强制规则 2），且 vitest 里不需要 Tauri。

### 4.5 工具页：把"当前文件"提到 URL（`/tools/:id?path=…`）

现在 `ToolScaffold` 用 `useState<ToolFile>` 持有文件（`tool-scaffold.tsx:36`）。要支持"从首页拖入直达"，
必须让文件身份能被路由携带。推荐**URL 化**（与 `/data?root=&path=` 完全同构，也让 C4 的
"文件身份归宿主"有单一事实源）：

```tsx
const [params, setParams] = useSearchParams();
const abs = params.get("path") ?? "";
const file = abs ? { reportRoot: dirname(abs), path: fileName(abs) } : null;   // 用 lib/path.ts 纯函数
const handlePick = async () => { const sel = await pickFile({filters:[…]}); if (sel) setParams({ path: sel }); };
const dragActive = useFileDrop({ onDrop: (paths) => paths[0] && setParams({ path: paths[0] }) });
// <div key={abs}> 强制换文件重载（等价于现在的 key={reportRoot/path}）
```

收益：刷新/复制链接不丢文件；首页拖入只需 `navigate`；不再需要 `@tauri-apps/api/path` 的
`dirname/basename`（少一个 Tauri 依赖点）。代价：`tool-scaffold.test.tsx` 需要改成
`MemoryRouter initialEntries={["/tools/text?path=…"]}` 的写法（现有 4 个用例的 2 个要改）。

### 4.6 「树」工具（`tree.tsx`）与 `DataPage`

- `TreeTool` 走 `FileReader`（`tree.tsx:17-33`）**不需要路径**，天然与拖拽无关。
  若也要支持拖入，需要额外用 `@tauri-apps/plugin-fs` 的 `readTextFile` 按路径读——**建议本期不做**，
  保持"组件直挂类工具自带选文件"的现状。
- `DataPage` 拖入换源**本期不做**：它是"按 root 编排已有 manifest"的页，换文件语义等于回首页。
  建议只把空态文案（`data.tsx:131`）保留现状，避免范围膨胀。

---

## 5. 分步实施清单

| # | 改动 | 文件 | 验收 |
|---|---|---|---|
| 0 | **先做一次 3 分钟实测**：在真实 Tauri 窗口里打日志（DOM `dragover/drop` + 原生 `over/drop`），确认"DOM 收不到、原生命中" | 临时 | 两条日志分别验证；确认非 Tauri（`bun run dev` 直接开浏览器）时无异常 |
| 1 | 新增 `subscribeFileDrop` + `isTauri()` 降级 | `apps/gui/src/lib/file-drop.ts`（新） | `bun vitest run src/lib/file-drop.test.ts` |
| 2 | 新增判定纯函数 `resolveDropTarget(path)`（archive / tool / unknown） | `apps/gui/src/lib/file-drop.ts`（同文件即可） | 纯函数单测：`.zip`、`.log`、`.db`、无扩展名、大写扩展名 |
| 3 | 新增 `useFileDrop` 钩子 | `apps/gui/src/hooks/use-file-drop.ts`（新） | 单测：订阅 1 次、卸载解绑、StrictMode 双挂载、over 不触发 setState |
| 4 | `TauriOverlay` 删除 `PosixFile`/`getFilePath`/`onDragOver`/`onDrop`/`dataTransfer`，改挂 `useFileDrop`；文案与 filter 收窄到 zip | `apps/gui/src/components/TauriOverlay.tsx` | 见 §6 用例；**删掉** `TauriOverlay.test.tsx:48-90` 两个假测试 |
| 5 | `ToolScaffold` 文件身份 URL 化 + 挂 `useFileDrop` + 空态提示"或把文件拖到这里" | `apps/gui/src/routes/tools/tool-scaffold.tsx` | 集成测试：`?path=` 直达即渲染；拖入替换文件 |
| 6 | 首页单文件分流到工具页 | `apps/gui/src/components/TauriOverlay.tsx` | 集成测试：拖 `.log` → `navigate("/tools/text?path=…")` |
| 7 | 同步文档：`CLAUDE.md` 技术栈表补 `@tauri-apps/api/webview`；`docs/constraints.md` C4 的 `@tauri-apps/*` 实测清单（§"边界更正"表）**加一行 `lib/file-drop.ts`** | 文档 | `bun run check:ddd` 全绿 |
| 8 | 人工验收（**不可省**，vitest 覆盖不到 WebView2） | — | §6.3 清单逐条过 |

⚠️ 第 7 步不是形式主义：`docs/constraints.md:81-94` 明确记录过"检索面决定结论面"的教训，
新增的 `@tauri-apps/*` 落点必须同步进那张表，否则下一次审计又会得出错误清单。

---

## 6. 测试计划

### 6.1 必须新增

| 层 | 文件 | 断言要点 |
|---|---|---|
| Domain 纯函数 | `lib/file-drop.test.ts` | 4 种 payload → 归一化形状；`resolveDropTarget` 的分流表（含大小写、无扩展名、`.db` 归 sqlite 工具） |
| Hook | `hooks/use-file-drop.test.tsx` | mock `@tauri-apps/api/webview`；捕获 handler 手动触发；**卸载后不再回调**；`<StrictMode>` 下订阅被解绑一次；连续 100 次 `over` 不引起重渲染（用 render 计数） |
| 壳集成 | `routes/tools/tool-scaffold.test.tsx` | `?path=F:\data\system.log` → `resolveRenderer` 收到 `{path:"system.log",render:"text-view"}` 与 `"F:/data"`；拖入新文件 → 用新路径重挂 |
| 壳集成 | `components/TauriOverlay.test.tsx` | 拖 `.zip` → `invoke("load_archive")`；拖 `.log` → `navigate("/tools/text?path=…")`；拖 2 个 → 报错不加载；非 Tauri 环境不抛错 |
| 纯函数补测 | `lib/path.test.ts` | 补 `dirname/fileName`：`C:\task.db`→`C:`、UNC `\\srv\share\a.txt`→`//srv/share`、`/a.txt`→`""`、`a.txt`→`""` |

### 6.2 必须删除

- `TauriOverlay.test.tsx:48-72`（"navigates to data page when archive is dropped"）与
  `74-90`（"does not navigate on non-zip drops"）。
  它们断言的是一个**运行时不存在**的数据来源；留着它比没有测试更坏——它把"拖拽已覆盖"写进了
  事实，是这次调研里最值得记住的教训。

### 6.3 人工验收清单（真实 `tauri dev` 窗口）

| # | 操作 | 期望 |
|---|---|---|
| 1 | 拖 `.zip` 到首页 | 解压 → `/data?root=…` |
| 2 | 拖含 `report.json` 的文件夹到首页 | 直接进 `/data?root=…` |
| 3 | 拖不含 `report.json` 的文件夹到首页 | 明确报错（`目录中未找到 report.json: …`），不白屏 |
| 4 | 拖 `.log` / `.csv` / `.json` / `.evtx` 到首页 | 分别进 `/tools/text`、`/tools/csv`、`/tools/json`、`/tools/evtx`，且渲染出内容 |
| 5 | 拖 `.db` 到首页 | 进 `/tools/sqlite`（R1：按入口而非扩展名） |
| 6 | 在工具页拖入另一个文件 | 换文件重载，工具栏显示新文件名（**不允许**出现两份"当前文件"） |
| 7 | 拖入 2 个以上文件 | 明确提示"一次只能拖入一个"，不加载 |
| 8 | 从浏览器拖一段文字/一个链接进窗口 | 无反应、无报错（wry 的 `enter_is_valid` 门控，见 §3.3） |
| 9 | 拖拽悬停时高亮，移出后恢复 | enter/leave 生效，且拖拽期间不掉帧 |
| 10 | 开着 devtools 重复第 4 条 | 仍可用（坐标可能不准，但本方案不依赖坐标） |
| 11 | `bun run dev` 浏览器直开 → 触发相关代码 | 不抛异常（`isTauri()` 降级） |
| 12 | 拖超长路径（>260 字符）文件 | 正常（wry 用变长缓冲，见 §3.3） |
| 13 | **以管理员身份运行**后再拖 | 拖不进去（UIPI，见 §10），但页面必须显示「管理员/ UIPI」提示，而不是静默无响应 |

### 6.4 门禁

`bun run check:ddd`（lint + vitest + render-verify cargo test + 主程序 `cargo test -- --skip evtx`）全绿。
本方案**不动 Rust**，故 cargo 侧应保持 251 passed 不变；若变了说明误改了后端。

---

## 7. 坑与边界（实现时逐条核对）

1. **只挂一个监听**：`getCurrentWindow()` 与 `getCurrentWebview()` 同 label 都收（§3.1），
   两个 hook 同时挂 = 同一个 zip 解压两次。lazy route 保证了同一时刻只有一个宿主挂载，
   但**首页与工具页的 listener 不能同时存在于同一组件树**。
2. **StrictMode 双挂载**（`main.tsx:7-9`）：必须 `disposed` 标志 + 解绑，否则 dev 下
   `load_archive` 会跑两遍（真会解压两次到两个临时目录）。
3. **`over` 高频**：拖拽悬停期间每帧触发；只允许在 `enter`/`leave` 改状态。
4. **`over`/`leave` 无 `paths`**：别在 drop 之外的时机读路径。
5. **坐标不可靠**：devtools 打开时 position 可能失真（官方注），不要做元素级命中判定。
6. **一次多文件**：`paths` 是数组。必须显式定义策略（本方案：拒绝 + 提示），
   不要沿用旧的 `files.find(isArchive)`（它会"静默挑一个"，是隐式行为）。
7. **`.7z`/`.rar` 是空头承诺**：`decompress.rs:18-25` 只认 `.zip`，
   `load_archive` 对 `.7z` 会走 `load_archive_from_zip` → `decompress_file` → 报错。
   本方案要求同时收窄 UI 文案（`TauriOverlay.tsx:215`）与对话框过滤器（`:52`）。
8. **`.db` 三义**（R1，`docs/constraints.md:151-176`）：拖入 `.db` 只能按"通用多表库"入口
   走 `sqlite-view` 工具；EVTX 分析库必须带 `module:"evtx-analysis"`，**拖拽不带 module**，
   因此拖入分析库会按普通 sqlite 打开——这是可接受但需在文档写明的降级。
9. **路径归一（含一个真实的行为变化）**：`lib/path.ts` 的 `dirname`/`fileName` 是纯字符串实现，
   现有边界行为（`C:\a.txt` → `"C:"`、`/a.txt` → `""`、UNC → `//srv/share`）**无单测**，
   必须补测锁死。
   ⚠️ 现在的 `ToolScaffold` 用的是 `@tauri-apps/api/path::dirname`，它是一次 IPC
   （`path.js:673-675` → `invoke("plugin:path|dirname")` → Rust `Path::parent`），
   **Windows 上返回反斜杠** `F:\data`；改用 `lib/path.ts` 后变成正斜杠 `F:/data`。
   两者都安全（`joinAbs` 本就把反斜杠归一为正斜杠，`lib/path.test.ts:12-14` 已断言这一点；
   Rust 侧 `Path` 也接受 `/`），但这是**可观测的行为变化**——人工验收第 6 条要顺手比对
   `reportRoot` 的实际取值，确认渲染器（尤其 `sqlite-view` 的 `db_path`）没有因此走岔。
10. **拖拽与加载并发**：load 期间再次 drop 必须被 loading 标志挡住（现状 `TauriOverlay` 已有
    `loading` 遮罩，URL 化后 `ToolScaffold` 需自己加）。
11. **拖入路径的 fs scope**：Tauri 自动放行（§3.3）。这条是"白名单之外的兜底"，
    不要因此在 capability 里放开更大的范围。
12. **`dragDropEnabled: true` 的长尾代价**：未来任何页内 HTML5 拖拽（排序、拖动移动）在
    Windows 上会被原生命中拦截。目前 react-arborist 已 `disableDrag`/`disableDrop`，
    `VirtualTable` 无拖拽；若将来要加页内拖拽，需先解决这个二选一。
13. **以管理员身份运行 ⇒ 拖放必然不通（UIPI）**——真机第一次跑就踩到了，见 §10。这不是本仓代码
    的问题，**任何**实现（DOM 或原生）都拿不到事件；检测与提示已内置
    （Rust `is_elevated` 命令 + `components/elevation-notice.tsx`），但根本解法是别以管理员启动。

---

## 8. 未决问题（需人工拍板）

1. **首页拖入单个普通文件**：跳转到对应工具页（本文推荐，URL 可分享）还是**原地直接渲染**？
   前者多一次路由跳转但单一事实源清晰；后者需要首页也持有 `resolveRenderer`，壳逻辑重复。
2. **多文件拖入**：只提示拒绝（本文推荐），还是把多个文件当作一个 `copy-view` 成员集打开？
   后者要造 manifest，属于新功能。
3. **要不要顺手支持 `.7z`/`.rar`**（引入新依赖）还是只收窄文案？CLAUDE.md 强制规则 3
   要求"新增依赖必须说明 WHY"，本期建议只收窄文档与过滤器。
4. **`TreeTool` / `DataPage` 是否也要支持拖入**？本文建议都不做，保持工具区两类工具的边界。
5. **是否把本方案升级为 ADR**：`dragDropEnabled` 与"页内 HTML5 拖拽不可用"是一个**跨模块的架构约束**
   （未来每个做拖拽的人都会踩），按 `docs/adr/` 的定位，建议补一条 ADR-0005 而不是只留本调研。

---

## 9. 实施结果（2026-09-20）

**状态：已实现，`bun run check:ddd` 全绿。** 本节记录与 §4/§5 方案的偏差，供复核。

### 9.1 落点

| 文件 | 动作 | 内容 |
|---|---|---|
| `apps/gui/src/lib/file-drop.ts` | 新增 | `subscribeFileDrop()`：`isTauri()` 降级 + 四事件归一化 + 一次解绑 |
| `apps/gui/src/hooks/use-file-drop.ts` | 新增 | `useFileDrop({ onDrop }) → dragActive`；`handlerRef` + `disposed` + `over` 不 setState |
| `apps/gui/src/components/TauriOverlay.tsx` | 改写 | 删掉 Electron 式 `File.path` / DOM `onDrop` / `dataTransfer`；改挂原生事件；`.zip`→`load_archive`、未认领扩展名→当目录试 `load_archive`、被认领的→`/tools/:id?path=` |
| `apps/gui/src/routes/tools/tool-scaffold.tsx` | 改写 | 文件身份 URL 化（`?path=`）+ `splitToolPath()` + 挂 `useFileDrop` + 空态/悬停提示 |
| `apps/gui/src/renderers/index.tsx` | 重构 | `memberRender` 的扩展名循环抽成 `memberRendererForPath()`（**无认领返回 `undefined`**）；`memberRender` 对外语义不变（`renderers/index.test.tsx` 11 条全绿） |
| `apps/gui/src/routes/tools/tool-definitions.ts` | 新增函数 | `toolIdForPath()`：路径 → 工具 id（自注册表派生，不手抄表） |
| `apps/gui/src/lib/path.ts` | 首次有测试 | `dirname`/`fileName` 补 5 条边界（根盘符 / UNC / 无目录段） |
| `apps/gui/eslint.config.mjs` | 门禁加一条 | `renderers/**` 禁止 import `~/lib/file-drop` / `~/hooks/use-file-drop` |

### 9.2 与方案的偏差（4 处，均有理由）

1. **§4.4 说的 `resolveDropTarget` 单一纯函数没有落成。** 拆成两半：扩展名认领表留在注册表
   （`memberRendererForPath`，唯一事实源），"认领→工具 id"落在 `tool-definitions.ts::toolIdForPath`。
   理由：把 ext→render 优先级抄进 `lib/` 等于多出第二份"手抄渲染器表格"——正是 CLAUDE.md 明令禁止、
   且历史上已经翻过车的做法。
2. **首页对工具表用动态 `import()`（`findToolId`）。** 静态 import `tool-definitions` 会把 9 个渲染器
   连带拽进首页首屏 chunk；改成真的拖入单文件时才拉。代价：测试要预热模块图——
   `TauriOverlay.test.tsx` 顶部静态 import 了 `toolIdForPath`，否则全量跑（模块收集可达 70s）时
   该动态 import 会超过 `waitFor` 默认 1s，把断言变成 flaky（首轮全量跑确实红了 2 条，已修）。
3. **§6.2 说的"删除两个假测试"执行成"替换"。** 同一意图改由**原生事件**驱动
   （zip → `load_archive`；非 zip 不导航），保留覆盖面但换掉假的数据来源。
4. **多了一条门禁**（见 9.1 末行）。窗口级监听挂两次会重复加载，用 eslint 挡住比写文档可靠；
   `docs/constraints.md` C4 的门禁描述与实测清单已同步（`renderers/` 产品代码三组命中仍为 0）。

**未做**（按 §8 判断需人工拍板）：`TreeTool` / `DataPage` 的拖入、`.7z`/`.rar` 真支持、ADR-0005。

### 9.3 验证（2026-09-20 本机实测）

| 检查 | 结果 |
|---|---|
| `bun run check:ddd`（工作目录 `apps/gui`） | **exit 0** |
| ├ eslint | 0 errors / 10 warnings（**全部为改动前既有**） |
| ├ vitest | **45 files / 423 tests 全绿**（净新增 26 个用例：`lib/file-drop.test.ts` 3、`hooks/use-file-drop.test.tsx` 7、`lib/path.test.ts` +5、`TauriOverlay.test.tsx` +6〔含替换掉的 2 个假用例〕、`tool-scaffold.test.tsx` +5） |
| ├ `render-verify cargo test` | 20 passed / 0 failed |
| └ 主程序 `cargo test -- --skip evtx` | 265 passed / 0 failed / 47 filtered |
| `tsc --noEmit` | exit 0（注意 `check:ddd` **不含** tsc，只有 `bun run build` 跑） |

> ⚠️ **仍未回归的部分**：vitest 覆盖不到 WebView2。§6.3 的 12 条必须在真实 `tauri dev` 窗口里逐条过，
> 尤其 #1（zip 解压）、#4（单文件分流）、#6（换文件不出现双份"当前文件"）、#9（悬停高亮且不掉帧）、
> #10（devtools 开着仍可用）。本次交付**只到"门禁全绿 + 单测覆盖"**，不等于"真机已验证"。

---

## 10. 真机问题一：管理员运行 ⇒ UIPI 拦掉拖放（2026-09-20）

**现象**（使用者原话）：「文件拖拽到界面提示无法拖拽」——窗口内全程显示禁止光标（🚫），
没有任何反应，也没有报错。

**取证**：本机 `hotech-analyzer-gui` 进程完整性级别 = `S-1-16-12288`（**High** = 已提升），
同会话的 `tauri` CLI（父）与 shell 也都是 High。仓库里**没有**任何
`requireAdministrator` / `requestedExecutionLevel`（全仓 0 命中）→ 进程是**从提升的终端继承了令牌**，
不是程序自己要求提权的。

**原因（一手来源）**：Windows 的 UIPI（User Interface Privilege Isolation，与 MIC 配套）
**拦截「低完整性 → 高完整性」的窗口消息**，而拖放正是靠窗口消息实现的。资源管理器跑在 Medium，
本进程在 High，于是消息在到达前就被丢掉：DOM 的 `dragover`/`drop` 与 Tauri 原生的
`tauri://drag-*` 都**不会**触发。

> 微软原文（`learn.microsoft.com` 存档博客，2010，至今有效）：
> `UIPI blocks Windows messages being sent from process with a lower MIC level to one running at a
> higher MIC level. Drag-and-drop is implemented via Windows messages.`
> `You can use ChangeWindowsMessageFilterEx in your application to allow specified Windows messages
> to not be blocked. Unfortunately, this isn't recommended as a safe solution for drag and drop
> due to the messages that drag and drop uses.`
> **`The bottom line is that drag and drop from Windows Explorer will not work if your application is elevated.`**
> —— <https://learn.microsoft.com/en-us/archive/blogs/patricka/q-why-doesnt-drag-and-drop-work-when-my-application-is-running-elevated-a-mandatory-integrity-control-and-uipi>

**结论：这不是前端/后端代码的缺陷，靠改代码修不好。** 微软明确不建议用
`ChangeWindowMessageFilterEx` 放开拖放所需的 `WM_DROPFILES`/`WM_COPYGLOBALDATA` 等消息
（那正是 UAC 边界的一部分）。本仓据此**不实现**该绕过。

**本仓的处理**（把「静默无响应」变成「一句可执行的话」）：

| 落点 | 内容 |
|---|---|
| `src-tauri/src/lib.rs::is_elevated` | 新命令：`OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY)` + `GetTokenInformation(TokenElevation)`；非 Windows 恒 `false` |
| `src-tauri/Cargo.toml` | windows-sys 多开一个既有 feature `Win32_System_Threading`（不是新依赖） |
| `src/lib/host-env.ts::isElevated` | Tauri IO 接缝：非 Tauri / 命令失败一律 `false`（宁可少提示，不要误报；只认严格 `true`） |
| `src/components/elevation-notice.tsx` | 提升时显示：原因是 UIPI、出路是「选择文件 / 目录」或「以普通权限重启」 |
| `components/TauriOverlay.tsx`、`routes/tools/tool-scaffold.tsx` | 两个拖拽落点各挂一处 |

**给使用者的两条出路**：
1. **从非提升的终端**启动（推荐）：普通 PowerShell / Windows Terminal 里 `bun run tauri dev`。
2. 已经提升、又不想重开终端时：用 `explorer.exe <exe 路径>` 启动——资源管理器在 Medium，
   它拉起的子进程也落在 Medium。

> ⚠️ 本条是**环境问题**，不是回归：旧实现（DOM + `dataTransfer`）在同样的管理员会话下**同样收不到**
> 任何事件——只是它读的那个 `File.path` 本来就不存在，所以看起来"更糟"。两条路都无法绕过 UIPI。

**本轮验证（2026-09-21）**：`bun run check:ddd` **exit 0** —— eslint 0 errors / 10 warnings（皆既有）；
vitest **47 files / 432 tests 全绿**（本次 +2 文件 +9 用例：`lib/host-env.test.ts` 5、
`components/elevation-notice.test.tsx` 2、`TauriOverlay.test.tsx` +2）；render-verify 20 passed；
主程序 `cargo test -- --skip evtx` **266 passed / 0 failed**（+1 = `host_env_tests::is_elevated_is_stable`，
证明新命令真的被编译并执行）；`tsc --noEmit` exit 0。

**只能由人做的那一步**：以**普通权限**启动后，从资源管理器拖一个 `.zip` / `.log` 进窗口。
本节能交付的是「代码 + 单测 + 门禁 + 环境取证」；**"替你完成一次真实拖放"做不到**——
所以 §6.3 的清单仍然算未回归。

---

## 附录 A：证据索引（全部来自本机一手来源）

**Tauri / wry（crate 源码，路径相对 `~/.cargo/registry/src/index.crates.io-*/）**

| 事实 | 出处 |
|---|---|
| `DragDropEvent` 四形态（Rust） | `tauri-runtime-2.11.3/src/window.rs:97-114` |
| `DragDropEvent` 四形态（wry，含跨平台文档注释） | `wry-0.55.1/src/lib.rs:2173-2198` |
| WindowContent webview 走窗口事件路径 | `tauri-runtime-wry-2.11.4/src/lib.rs:4862-4895` |
| 同 label 派发（`EventTarget::labeled` = `AnyLabel`） | `tauri-2.11.5/src/manager/window.rs:198-270`、`tauri-2.11.5/src/event/mod.rs:66-73` |
| drop 时自动放行 fs scope | `tauri-2.11.5/src/manager/window.rs:232-240`、`tauri-2.11.5/src/manager/webview.rs:721-728` |
| 事件名常量 | `tauri-2.11.5/src/manager/window.rs:36-39` |
| `dragDropEnabled` 语义（Rust 配置） | `tauri-utils-2.9.3/src/config.rs:1943-1947` |
| Windows 上替换 WebView2 子窗口的 drop target | `wry-0.55.1/src/webview2/drag_drop.rs:43-76` |
| Windows 上四个回调齐全 + `enter_is_valid` 门控 + `ScreenToClient` | `wry-0.55.1/src/webview2/drag_drop.rs:158-250` |
| Windows 上路径来自 `CF_HDROP`/`DragQueryFileW`，超长路径支持，非文件对象返回 None | `wry-0.55.1/src/webview2/drag_drop.rs:97-154` |
| Linux/macOS 同样四事件 | `wry-0.55.1/src/webkitgtk/drag_drop.rs:83-129`、`wry-0.55.1/src/wkwebview/drag_drop.rs:45-100` |

**前端包（`apps/gui/node_modules/@tauri-apps/api`@2.11.0）**

| 事实 | 出处 |
|---|---|
| payload 联合类型 | `webview.d.ts:21-35` |
| `onDragDropEvent` 签名 + devtools 坐标注意 | `webview.d.ts:385-413` |
| 「置 false 才能在 Windows 用 HTML5 拖拽」 | `webview.d.ts:450-454` |
| 一次订阅 4 事件、返回 1 个 `unlisten` | `webview.js:548-580` |
| 事件名字面量 | `event.js:29-32` |
| `getCurrentWindow()` 也提供同名方法 | `window.d.ts:1234-1251` |
| `isTauri()` 导出 | `core.d.ts:191,193` |

**本仓**

| 事实 | 出处 |
|---|---|
| `dragDropEnabled: true` | `apps/gui/src-tauri/tauri.conf.json:18` |
| 假实现（Electron 式 `File.path`） | `apps/gui/src/components/TauriOverlay.tsx:11-32,149-174` |
| 假测试 | `apps/gui/src/components/TauriOverlay.test.tsx:48-90` |
| 工具页现有拆解（`dirname/basename`） | `apps/gui/src/routes/tools/tool-scaffold.tsx:40-59` |
| `load_archive` 收文件与目录 | `apps/gui/src-tauri/src/application/archive_service.rs:10-24` |
| 只支持 `.zip` | `apps/gui/src-tauri/src/application/decompress.rs:18-25` |
| `operator_load_file` 的 path/reportRoot 契约 | `apps/gui/src-tauri/src/application/operator_manager.rs:68-105`、`apps/gui/src/pipelines/operator-source.ts:63-67` |
| 扩展名 → 渲染器唯一事实源 | `apps/gui/src/renderers/index.tsx:141-150`、`apps/gui/src/renderers/renderers.json` |
| 渲染器 → 工具卡派生 | `apps/gui/src/routes/tools/tool-definitions.ts:28-36` |
| C4 门禁（渲染器禁 `@tauri-apps/*`） | `apps/gui/eslint.config.mjs:32-68`、`docs/constraints.md:61-94` |
| 事件监听已有先例 + 缺 `disposed` 的反例 | `apps/gui/src/components/evtx-progress.tsx:22-54` |
| StrictMode | `apps/gui/src/main.tsx:7-9` |
| 拖拽场景早已写进 ADR | `docs/adr/0004-renderer-plugin-system.md:94-99` |
| `dirname/fileName` 无单测 | `apps/gui/src/lib/path.ts:4-14` vs `apps/gui/src/lib/path.test.ts`（只测 `joinAbs`） |

**上游 issue（作为现象佐证，非结论依据）**

- [tauri-apps/tauri#14055](https://github.com/tauri-apps/tauri/issues/14055) ——
  `dragDropEnabled: true` 时无法同时处理文件路径与 text/plain 拖放；与 wry 的 `CF_HDROP` 门控一致。
