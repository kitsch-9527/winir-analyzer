import { describe, expect, it } from "vitest";
import {
  csvToText,
  generateBackupTree,
  generateCsvRows,
  generateTextLines,
} from "./gen-data";

describe("gen-data（压测数据生成器）", () => {
  it("generateCsvRows 生成指定行数、确定性内容", () => {
    const a = generateCsvRows(1000);
    const b = generateCsvRows(1000);
    expect(a.headers).toContain("id");
    expect(a.rows).toHaveLength(1000);
    // 确定性：同参数两次生成完全一致
    expect(a.rows).toEqual(b.rows);
    // 行维度一致性：每行与 header 等宽
    for (const row of a.rows) expect(row).toHaveLength(a.headers.length);
  });

  it("csvToText 首行为表头，行数与数据一致", () => {
    const data = generateCsvRows(50);
    const text = csvToText(data);
    const lines = text.split("\n");
    expect(lines[0]).toBe(data.headers.join(","));
    expect(lines).toHaveLength(51); // 表头 + 50 行
  });

  it("generateTextLines 数与确定性", () => {
    const a = generateTextLines(500);
    const b = generateTextLines(500);
    expect(a).toHaveLength(500);
    expect(a).toEqual(b);
    expect(a[0]).toMatch(/\[\w+\]/);
  });

  it("generateBackupTree 生成文件夹+文件的合法树", () => {
    const root = generateBackupTree();
    expect(root.metadata.type).toBe("folder");
    // 递归断言：所有文件夹的 children 均为合法节点
    const walk = (node: GenBackupNodeShape): void => {
      for (const c of node.children) {
        expect(c.metadata.path.length).toBeGreaterThan(0);
        walk(c);
      }
    };
    walk(root as GenBackupNodeShape);
    // 确定性
    const root2 = generateBackupTree();
    expect(root).toEqual(root2);
  });
});

// 局部类型别名（避免测试文件引入类型依赖)
type GenBackupNodeShape = {
  metadata: { type: string; path: string };
  children: GenBackupNodeShape[];
};