# WinIR Analyzer

WinIR Analyzer 是 [winir-toolbox](https://github.com/kitsch-9527/winir-toolbox) 的离线证据包查看器，源自 Hotech Analyzer GUI。上游在 Windows 主机采集数据，下游按报告中的 `sources`、`module` 和 `render` 展示证据。GUI 支持 ZIP、已解压目录、CSV、JSON、文本、注册表、SQLite 和 EVTX。

## 使用

安装 Bun、Node.js 22 或以上、Rust stable，以及当前平台的 [Tauri 2 构建依赖](https://v2.tauri.app/start/prerequisites/)。在根目录运行：

```sh
bun install --frozen-lockfile
cd apps/gui
bun run tauri dev
```

在 GUI 打开采集包，或用构建出的可执行文件运行 `winir-analyzer --path evidence.zip`。桌面应用沿用原 Tauri identifier 以保留升级身份。

只需要来源清单时，在仓库根目录执行 `bun apps/cli/index.ts ./evidence`。CLI 接受上游 v3 的目录或 report.json，输出 JSON，保留来源顺序和附加字段。状态按 badge 解释：0 通过、1 失败、其他值跳过。桌面端另有旧报告和 EPI v2 回归样本。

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
