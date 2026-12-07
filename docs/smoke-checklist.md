# csv-table 插件双模式人工冒烟清单

> 来源：迁移测试循环 stage-08。**人工执行，循环外勾选**——自动化契约测试
> （apps/gui/src/plugins-contract.test.ts）只覆盖调用语义等价，本清单覆盖真实窗口行为。
> 每项执行后在 `[ ]` 内打 `x`，发现问题记到 docs/test-log.md。

## 宿主模式（证据包内打开 csv 成员）

- [ ] 1. 打开一个含 csv 成员的证据包（可用 tests/fixtures/report/minimal-report 打包 zip），
      成员以 csv-table 渲染：表头/行数据/行数徽标与 manifest 一致
- [ ] 2. 在成员视图中执行排序（点列头）、全局搜索、翻页：行为与内置 csv 视图一致（服务端分页）

## 独立模式（工具区单独打开 csv 文件）

- [ ] 3. 工具区选择 csv 文件独立打开：渲染正常，加载进度事件可见（operator-progress）
- [ ] 4. 切换到另一个 csv 文件：旧会话释放、新数据渲染正确（无残留行）

## 大样本与异常

- [ ] 5. 打开 apps/gui/public/test-data/100k-lines.csv：滚动不卡顿、跳行/搜索响应正常（虚拟滚动）
- [ ] 6. 打开损坏文件（tests/fixtures/csv/broken.csv 可容忍；gbk.csv 应报可读错误而非白屏/崩溃）
