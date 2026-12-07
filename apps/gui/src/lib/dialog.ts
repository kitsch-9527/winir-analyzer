// ── Tauri 原生文件/目录选择（延迟 import，浏览器 dev / vitest 无 Tauri 时安全降级）──

export interface PickFileOptions {
  directory?: boolean;
  /** 文件过滤器；directory=true 时忽略。 */
  filters?: { name: string; extensions: string[] }[];
}

/**
 * 弹 Tauri 原生选择框。用户取消 → null；环境无 Tauri（浏览器 dev / vitest）→ 抛错，
 * 由调用方决定如何呈现（有的返回 null，有的给「需要 Tauri 环境」提示）。
 */
export async function pickFile(options: PickFileOptions = {}): Promise<string | null> {
  const { open } = await import("@tauri-apps/plugin-dialog");
  const selected = await open({
    multiple: false,
    directory: options.directory ?? false,
    ...(options.filters && options.filters.length > 0 ? { filters: options.filters } : {}),
  });
  return selected ?? null;
}