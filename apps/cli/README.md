# 报告来源索引

在仓库根目录执行以下命令，读取 WinIR v3 报告：

```sh
bun apps/cli/index.ts examples/service-inventory
bun apps/cli/index.ts examples/service-inventory/report.json
```

两种输入产生相同的 JSON。来源按采集顺序输出，保留附加字段，并根据 badge 添加 status。0 表示 passed，1 表示 failed，其余值表示 skipped。读取或解析失败时，CLI 将原因写入标准错误并返回退出码 1。

文件读取位于 [index.ts](index.ts)，版本检查与状态映射位于 [report.ts](report.ts)。运行 `bun test tests/contract` 可验证实际命令行入口。
