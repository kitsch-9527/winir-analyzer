function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function collectionStatus(badge: number) {
  if (badge === 0) return "passed";
  if (badge === 1) return "failed";
  return "skipped";
}

/** Index v3 sources in collection order, retaining producer-specific metadata. */
export function indexReport(report: unknown) {
  if (!isRecord(report) || report.renderer_version !== 3 || !Array.isArray(report.sources)) {
    throw new Error("需要 renderer_version 为 3 且包含 sources 数组的 report.json");
  }

  const sources = report.sources.map((source: unknown, index: number) => {
    if (!isRecord(source) || typeof source.path !== "string" || typeof source.badge !== "number") {
      throw new Error(`sources[${index}] 缺少有效的 path 或 badge`);
    }
    return { ...source, status: collectionStatus(source.badge) };
  });

  return { config_name: report.config_name, sources };
}
