# WinIR Analyzer

Windows 应急响应采集结束后，分析人员拿到的是一个证据包。WinIR Analyzer 在本地打开这个包，将报告中的每项来源关联到对应的 CSV、日志或数据库。采集由上游完成，查看证据时可以离线操作。[winir-toolbox](https://github.com/kitsch-9527/winir-toolbox)

![桌面端展示八条合成 Windows 服务记录，包括状态、启动类型与运行账户](docs/images/service-inventory.png)

## 复现截图

仓库附带一份合成的 Windows 服务清单。启动桌面端，选择 **Select Directory**，打开 `examples/service-inventory`。点击左侧的 `system/services.csv`，在表格搜索框输入 `Stopped`，可以找到 W32Time、Spooler 和 BITS。该示例可以直接随代码分发。[示例数据](examples/service-inventory)

<details>
<summary>查看证据包导入界面</summary>

![证据包入口支持选择 ZIP、选择目录和打开独立分析工具](docs/images/import.png)

</details>

只需 Bun 就能在仓库根目录检查同一个示例的采集状态：

```sh
bun apps/cli/index.ts examples/service-inventory
```

输出中 `system/services.csv` 的采集状态为 `passed`。这是采集器成功生成该来源的标记；表格中的 `Stopped` 描述的是 Windows 服务的运行状态。

## 从报告到视图

1. Rust 读取报告，将 `sources` 解析为带类型的来源记录。每条记录保留文件路径、模块和渲染类型。[报告模型](apps/gui/src-tauri/src/domain/report.rs)
2. React 根据来源构建导航树，再按渲染类型选择查看器。示例中的 `csv-table` 将服务清单交给表格组件。[来源树](apps/gui/src/lib/tree-items.ts) · [渲染器注册表](apps/gui/src/renderers/index.tsx)
3. 表格通过 Tauri 命令向后端请求数据页。仓库里的渲染验证程序还会检查前后端对渲染类型的约定。[CSV 查询入口](apps/gui/src/pipelines/csv.ts) · [渲染契约检查](apps/render-verify/src/check.rs)

## 启动桌面端

安装 Bun、Node.js 22 或以上、Rust stable，以及当前平台的 [Tauri 2 构建依赖](https://v2.tauri.app/start/prerequisites/)。在根目录运行：

```sh
bun install --frozen-lockfile
cd apps/gui
bun run tauri dev
```

在 GUI 打开采集包，或用构建出的可执行文件运行 `winir-analyzer --path evidence.zip`。桌面应用沿用原 Tauri identifier 以保留升级身份。

## 开发与验证

|目录|用途|
|---|---|
|apps/gui|React 界面、Tauri 桌面程序与 Rust 集成测试|
|apps/render-verify|离线报告结构与渲染检查|
|apps/cli|上游 v3 来源索引|
|crates、packages、plugins|本地解析库、共享 UI 和查看器插件|
|tests/fixtures|回归样本|

在仓库根执行：

```sh
bun test tests/contract
(cd apps/gui && bun run lint && bun run test && bun run build)
cargo test --locked --manifest-path apps/render-verify/Cargo.toml
cargo test --locked --manifest-path apps/gui/src-tauri/Cargo.toml
```

[发布整理记录](docs/open-source-plan.md) · [工作流](.github/workflows/test.yml) · [上游证据包规范](https://github.com/kitsch-9527/winir-toolbox/blob/37e7111eac5b4762cf87f201f57378e3843c5889/docs/evidence-package.md)
