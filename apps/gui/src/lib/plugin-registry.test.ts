import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  assertPluginManifestsCovered,
  PLUGIN_MANIFESTS,
  type PluginManifest,
} from "./plugin-registry";

// 三端共用夹具（设计稿 D8 同款思路）：清单消费缝与 plugins-contract.test 共用同一份
// plugin.json，任何一侧改动都会在这里被对账。

const PLUGIN_SRC_ROOT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../plugins",
);

function collectSources(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      collectSources(full, out);
    } else if (/\.(ts|tsx)$/.test(entry)) {
      out.push(full);
    }
  }
  return out;
}

describe("插件源码契约（ADR-0004 §6，测试即门禁）", () => {
  // plugins/** 在 apps/gui 的 ESLint 配置目录之外（ESLint 10 拒绝枚举），
  // 门禁以文件扫描测试承担：插件只走 PluginAPI，直调 Tauri 会把双模式拆成两套行为。
  it("插件源码禁止 import @tauri-apps/*（invoke 只存在于 @hotech/ui 的 createPluginAPI）", () => {
    const sources = collectSources(PLUGIN_SRC_ROOT);
    expect(sources.length).toBeGreaterThan(0);
    const offenders = sources.filter((file) =>
      /from\s+["']@tauri-apps\//.test(readFileSync(file, "utf8")),
    );
    expect(
      offenders.map((f) => relative(PLUGIN_SRC_ROOT, f)),
    ).toEqual([]);
  });
});

describe("插件清单消费缝（ADR-0006 fail-closed）", () => {
  it("静态发现非空且 csv-table 在列", () => {
    expect(PLUGIN_MANIFESTS.length).toBeGreaterThan(0);
    expect(PLUGIN_MANIFESTS.map((m) => m.id)).toContain("csv-table");
  });

  it("清单声明被宿主注册表覆盖时通过", () => {
    expect(() =>
      assertPluginManifestsCovered([{ render: "csv-table" }], PLUGIN_MANIFESTS),
    ).not.toThrow();
  });

  it("声明了注册表里不存在的 render 即抛错并点名插件", () => {
    expect(() => assertPluginManifestsCovered([{ render: "csv-table" }], [
      { ...PLUGIN_MANIFESTS[0], render: "ghost-render" },
    ])).toThrow(/ghost-render.*漂移|漂移.*ghost-render/s);
  });

  it("插件 id 重复即抛错", () => {
    const duplicated: PluginManifest[] = [PLUGIN_MANIFESTS[0], { ...PLUGIN_MANIFESTS[0] }];
    expect(() =>
      assertPluginManifestsCovered([{ render: "csv-table" }], duplicated),
    ).toThrow(/重复/);
  });
});
