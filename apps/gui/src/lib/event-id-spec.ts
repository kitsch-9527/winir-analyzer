// ── Win 风格事件 ID 筛选语法（前端校验）──
// 与后端 parse_event_id_spec（evtx_analysis.rs）同规则：逗号分隔；
// `5-99` 闭区间；首字符 `-` 前缀 = 排除（`-76`、`-5-99`）。
// 后端是最终防线，这里负责对话框内的即时红字反馈。

export interface EventIdSpec {
  includeIds: number[];
  includeRanges: [number, number][];
  excludeIds: number[];
  excludeRanges: [number, number][];
}

export type ParseEventIdResult = EventIdSpec | { error: string };

const MAX_TERMS = 128;

export function isEventIdSpecError(r: ParseEventIdResult): r is { error: string } {
  return "error" in r;
}

export function parseEventIdSpec(input: string): ParseEventIdResult {
  const spec: EventIdSpec = {
    includeIds: [],
    includeRanges: [],
    excludeIds: [],
    excludeRanges: [],
  };
  const trimmed = input.trim();
  if (!trimmed) return spec;

  const terms = trimmed.split(",");
  if (terms.length > MAX_TERMS) {
    return { error: `事件 ID 条件过多（最多 ${MAX_TERMS} 项）` };
  }

  for (const term of terms) {
    const t = term.trim();
    if (!t) return { error: "存在空的 ID 项（检查多余逗号）" };
    const excluded = t.startsWith("-");
    const body = excluded ? t.slice(1).trim() : t;
    if (!body) return { error: `无法解析的 ID 项: ${t}` };

    const dashIdx = body.indexOf("-");
    let loS = body;
    let hiS: string | null = null;
    if (dashIdx !== -1) {
      loS = body.slice(0, dashIdx).trim();
      hiS = body.slice(dashIdx + 1).trim();
    }
    const lo = Number(loS);
    if (!Number.isInteger(lo) || lo < 0 || lo > 0xffffffff) {
      return { error: `无法解析的 ID: ${loS}` };
    }
    let hi = lo;
    if (hiS !== null) {
      if (!hiS) return { error: `无法解析的范围: ${t}（范围两端必填）` };
      hi = Number(hiS);
      if (!Number.isInteger(hi) || hi < 0 || hi > 0xffffffff) {
        return { error: `无法解析的 ID: ${hiS}` };
      }
    }
    if (lo > hi) return { error: `ID 范围倒序: ${t}（应为 小-大）` };

    if (excluded && hiS !== null) spec.excludeRanges.push([lo, hi]);
    else if (excluded) spec.excludeIds.push(lo);
    else if (hiS !== null) spec.includeRanges.push([lo, hi]);
    else spec.includeIds.push(lo);
  }
  return spec;
}
