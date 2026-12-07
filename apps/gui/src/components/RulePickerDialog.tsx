// ── 更改规则对话框（统计页「场景命中」区的热重算入口）──
// 规则目录（会话内记忆 → 预设规则库）→ list_rules 拉取规则文件复选 →
// 应用 = operator_reapply_rules 在现有分析库上重跑路由（不重新解析 EVTX）。
// 预勾选：优先当前生效规则（AnalysisMeta.rules）；无生效规则时按 EVTX 通道
// 匹配预设（rules.channels ∩ AnalysisMeta.channels）；匹配规则排序靠前。
// YAML 非法的文件由 list_rules 静默跳过（与解析侧同一口径）。

import { useCallback, useEffect, useMemo, useState } from "react";
import type { RuleInfo, ScenarioRebuildReport } from "~/pipelines/evtx-analysis";
import { listRules, reapplyRules } from "~/pipelines/evtx-analysis";
import { getLastRulesDir, setLastRulesDir } from "~/lib/evtx-rules-dir";
import { pickFile } from "~/lib/dialog";

export interface RulePickerDialogProps {
  open: boolean;
  sessionId: string;
  /** 当前生效的规则文件路径（AnalysisMeta.rules），用于预勾选 */
  currentRules: string[];
  /** 当前 EVTX 的通道集合（AnalysisMeta.channels）——无生效规则时按它预勾选 */
  channels?: string[];
  onApplied: (report: ScenarioRebuildReport) => void;
  onClose: () => void;
}

/** 预勾选集合：生效规则优先；否则通道匹配（交集非空即勾）。 */
function presetSelection(
  list: RuleInfo[],
  currentRules: string[],
  channels: string[],
): Set<string> {
  const sel = new Set<string>();
  if (currentRules.length > 0) {
    const current = new Set(currentRules);
    for (const r of list) {
      if (current.has(r.file_path)) sel.add(r.file_path);
    }
    return sel;
  }
  const ch = new Set(channels.map((c) => c.toLowerCase()));
  if (ch.size === 0) return sel;
  for (const r of list) {
    if (r.channels.some((c) => ch.has(c.toLowerCase()))) sel.add(r.file_path);
  }
  return sel;
}

/** 排序：通道匹配的规则排前，其余保持原序（稳定）。 */
function sortRulesByChannels(list: RuleInfo[], channels: string[]): RuleInfo[] {
  const ch = new Set(channels.map((c) => c.toLowerCase()));
  if (ch.size === 0) return list;
  const rank = (r: RuleInfo) =>
    r.channels.some((c) => ch.has(c.toLowerCase())) ? 0 : 1;
  return [...list]
    .map((r, i) => ({ r, i }))
    .sort((a, b) => rank(a.r) - rank(b.r) || a.i - b.i)
    .map(({ r }) => r);
}

export function RulePickerDialog({
  open,
  sessionId,
  currentRules,
  channels = [],
  onApplied,
  onClose,
}: RulePickerDialogProps) {
  const [dir, setDir] = useState("");
  const [rules, setRules] = useState<RuleInfo[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [applying, setApplying] = useState(false);

  // 通道匹配排序（displayedRules 供渲染；selected 顺序无关）
  const displayedRules = useMemo(
    () => (rules ? sortRulesByChannels(rules, channels) : null),
    [rules, channels],
  );

  // 打开时：回填目录（会话记忆 → 预设规则库）并自动载入
  useEffect(() => {
    if (!open) return;
    const initial = getLastRulesDir();
    setDir(initial);
    setRules(null);
    setError(null);
    setSelected(new Set());
    setApplying(false);
    if (initial) {
      void loadDir(initial);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 仅在打开瞬间初始化
  }, [open]);

  const loadDir = useCallback(
    async (d: string) => {
      const trimmed = d.trim();
      if (!trimmed) return;
      setLoading(true);
      setError(null);
      try {
        const list = await listRules(trimmed);
        setRules(list);
        setLastRulesDir(trimmed);
        // 预勾选：生效规则优先；否则按 EVTX 通道匹配
        setSelected(presetSelection(list, currentRules, channels));
      } catch (e: unknown) {
        setRules(null);
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setLoading(false);
      }
    },
    [currentRules, channels],
  );

  const toggle = useCallback((path: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }, []);

  const apply = useCallback(async () => {
    setApplying(true);
    setError(null);
    try {
      const report = await reapplyRules(sessionId, [...selected]);
      onApplied(report);
      onClose();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setApplying(false);
    }
  }, [sessionId, selected, onApplied, onClose]);

  // Esc = 取消
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !applying) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, applying, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/45 pt-[10vh]"
      onMouseDown={() => {
        if (!applying) onClose();
      }}
      data-testid="rule-picker-overlay"
    >
      <div
        role="dialog"
        aria-label="更改规则"
        onMouseDown={(e) => e.stopPropagation()}
        className="w-[520px] max-w-[94vw] overflow-hidden rounded-xl border border-border bg-background shadow-2xl"
      >
        <div className="flex items-center gap-2 border-b border-border/60 px-4 py-2.5">
          <span className="text-sm font-semibold">更改规则（热重算）</span>
          <span className="text-[11px] text-muted-foreground">不重新解析，直接重建场景表</span>
          <button
            type="button"
            aria-label="关闭"
            onClick={onClose}
            disabled={applying}
            className="ml-auto rounded px-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40"
          >
            ✕
          </button>
        </div>

        <div className="flex flex-col gap-2.5 px-4 pb-2 pt-3">
          {/* 规则目录：手动输入或点「浏览」调原生目录选择器 */}
          <div className="flex items-center gap-2">
            <label className="shrink-0 text-xs text-muted-foreground">规则目录:</label>
            <input
              type="text"
              value={dir}
              onChange={(e) => setDir(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void loadDir(dir);
              }}
              placeholder="规则 YAML 所在目录（可手动输入或点「浏览」选择）"
              className="h-7 min-w-0 flex-1 rounded-md border border-border bg-background px-2 font-mono text-xs outline-none focus:border-primary focus:ring-2 focus:ring-primary/10"
            />
            <button
              type="button"
              onClick={async () => {
                const picked = await pickFile({ directory: true }).catch(() => null);
                if (picked) {
                  setDir(picked);
                  void loadDir(picked);
                }
              }}
              className="shrink-0 rounded-md border border-border px-2.5 py-1 text-xs transition-colors hover:bg-accent"
            >
              浏览…
            </button>
            <button
              type="button"
              onClick={() => void loadDir(dir)}
              className="shrink-0 rounded-md border border-border px-2.5 py-1 text-xs transition-colors hover:bg-accent"
            >
              载入
            </button>
          </div>
          <p className="text-[11px] leading-snug text-muted-foreground">
            ⓘ 可手动输入路径后点「载入」，或点「浏览」选择目录；载入后列出目录下可解析的规则
            YAML（.yml/.yaml），勾选后应用到当前库。
          </p>

          {/* 规则文件列表 */}
          {loading && <p className="text-xs text-muted-foreground">载入规则中…</p>}
          {error && <p className="text-xs text-destructive">{error}</p>}
          {displayedRules !== null && !loading && (
            <>
              <p className="text-[11px] text-muted-foreground" data-testid="rules-loaded-hint">
                已载入 {displayedRules.length} 条规则，已勾选 {selected.size} 条
                {channels.length > 0 && "；通道匹配的规则排在前面"}
              </p>
              {displayedRules.length === 0 ? (
                <p className="rounded-md border border-dashed border-border px-3 py-3 text-center text-xs text-muted-foreground">
                  目录下没有可解析的规则 YAML（.yml/.yaml）
                </p>
              ) : (
                <ul className="max-h-56 space-y-0.5 overflow-auto rounded-md border border-border/60 p-1">
                  {displayedRules.map((r) => {
                    const ch = new Set(channels.map((c) => c.toLowerCase()));
                    const matched =
                      channels.length > 0 &&
                      r.channels.some((c) => ch.has(c.toLowerCase()));
                    return (
                      <li key={r.file_path}>
                        <label className="flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-xs hover:bg-accent">
                          <input
                            type="checkbox"
                            checked={selected.has(r.file_path)}
                            onChange={() => toggle(r.file_path)}
                            className="h-3.5 w-3.5 accent-primary"
                          />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate font-medium" title={r.file_path}>
                              {r.name}
                              <span className="ml-1.5 font-normal text-muted-foreground">
                                → {r.table}
                              </span>
                              {matched && (
                                <span className="ml-1.5 rounded bg-primary/10 px-1 py-px text-[10px] font-medium text-primary">
                                  ✓ 通道匹配
                                </span>
                              )}
                            </span>
                            <span className="block truncate text-[10.5px] text-muted-foreground" title={r.file_path}>
                              {r.event_ids.length > 0 ? `EventID: ${r.event_ids.join(",")}` : r.channels.length > 0 ? `通道: ${r.channels.join(",")}` : r.file_path}
                            </span>
                          </span>
                        </label>
                      </li>
                    );
                  })}
                </ul>
              )}
            </>
          )}

          <p className="text-[11px] leading-snug text-muted-foreground">
            ⓘ 应用后按所选规则在当前分析库上重建场景表；事件数据与统计不受影响，消息库不变。
          </p>
        </div>

        <div className="flex items-center gap-2 px-4 pb-3.5 pt-2">
          <span className="flex-1" />
          <button
            type="button"
            onClick={onClose}
            disabled={applying}
            className="rounded-md border border-border px-3 py-1 text-xs transition-colors hover:bg-accent disabled:opacity-40"
          >
            取消
          </button>
          <button
            type="button"
            onClick={() => void apply()}
            disabled={applying || selected.size === 0}
            className="rounded-md bg-primary px-3.5 py-1 text-xs font-semibold text-primary-foreground transition-colors hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {applying ? "重算中…" : `应用到当前库${selected.size > 0 ? `（${selected.size} 条规则）` : ""}`}
          </button>
        </div>
      </div>
    </div>
  );
}

export default RulePickerDialog;
