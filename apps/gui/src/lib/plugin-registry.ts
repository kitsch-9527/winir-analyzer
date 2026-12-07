// ── 插件清单消费（ADR-0004 / ADR-0006）──
//
// 插件清单（`plugins/*/plugin.json`）是渲染器体系的第二声明来源。宿主**静态发现**
// （vite 构建期内联 JSON，无运行时 IO），经 fail-closed 校验并入 `RENDERER_DEFS`
// 单一事实源——清单声明必须被宿主注册表覆盖，漂移当场抛错（与 `buildRendererDefs`
// 的缺绑定/多余绑定断言同一哲学）。
//
// 本缝先锁定「清单 ↔ 注册表」一致性，防止清单腐化成第二张无人对账的注册表；
// 插件 bundle 的动态代码加载尚未落地（ADR-0006 范围冻结 + kill criterion 约束），
// 落地后清单条目才允许引入宿主注册表之外的新 render 值。

import csvTableManifest from "../../../../plugins/csv-table/plugin.json";

export interface PluginManifest {
  id: string;
  name: string;
  render: string;
  module: string;
  extensions: string[];
}

/** 静态发现的插件清单。新增插件 = 在此追加一个 import（直至动态发现落地）。 */
export const PLUGIN_MANIFESTS: PluginManifest[] = [csvTableManifest as PluginManifest];

/**
 * fail-closed 校验：每张插件清单的 render 必须存在于宿主渲染器注册表，id 不得重复。
 * `manifests` 参数仅供测试注入；生产调用省略（用静态发现的 PLUGIN_MANIFESTS）。
 */
export function assertPluginManifestsCovered(
  defs: readonly { render: string }[],
  manifests: readonly PluginManifest[] = PLUGIN_MANIFESTS,
): void {
  const known = new Set(defs.map((d) => d.render));
  const ids = new Set<string>();
  for (const manifest of manifests) {
    if (!known.has(manifest.render)) {
      throw new Error(
        `插件 "${manifest.id}" 声明的 render "${manifest.render}" 不在宿主渲染器注册表中——清单与注册表漂移`,
      );
    }
    if (ids.has(manifest.id)) {
      throw new Error(`插件 id "${manifest.id}" 重复`);
    }
    ids.add(manifest.id);
  }
}
