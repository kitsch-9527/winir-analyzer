// ── process-view 渲染器：进程证据主从联动 ──
//
// 数据契约：`docs/process-evidence-design.md`（CLI 仓）§1「pid 是唯一关联键，路径约定即索引」。
// 左清单（processes.csv 全列）↔ 右详情（proc_detail/<pid>.json），点击行按 pid 切换。
//
// 设计约束：
// - **C4**：本组件不 invoke——取数走 `~/pipelines/process`（唯一 Tauri IO 出口）。
// - **C8**：本组件只消费 `ReportSource` + 报告根，不持有会话态。
// - **tolerant reader**：详情元素的形状由 CLI 的 ps builtin 拥有，此处不锁字段——
//   有哪个分节渲染哪个分节，缺的不崩、不造数据（与 schema「只锁顶层键与数组存在性」对齐）。
// - **显形降级**：声明详情数 > 实载入数时，详情面板顶部标注差值，不静默当作「无详情」。

import { useEffect, useMemo, useState } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import { Activity, AlertTriangle, Network, Workflow } from "lucide-react";
import type { ProcessEvidence, ProcessRow } from "~/lib/report";
import type { ReportSource } from "~/lib/report";
import { fileName } from "~/lib/path";
import { VirtualTable, PAGE_SIZE_ALL_ROWS } from "~/components/VirtualTable";
import type { PageLoader } from "~/components/VirtualTable";
import { ErrorBanner, LoadingState } from "~/components/ui/primitives";
import { detailPid, isDetailMember, loadProcessEvidence } from "~/pipelines/process";

export interface ProcessViewRendererProps {
  source: ReportSource;
  reportRoot: string;
}

const PROCESS_LIST_NAME = "processes.csv";

/** 详情分节渲染顺序（设计文档 §1.2 的字段序；缺的自动跳过）。 */
const SECTIONS: { key: string; label: string }[] = [
  { key: "threads", label: "线程" },
  { key: "handles", label: "句柄" },
  { key: "open_files", label: "打开的文件" },
  { key: "network", label: "网络连接" },
  { key: "windows", label: "窗口" },
  { key: "env", label: "环境变量" },
  { key: "protection", label: "保护级别" },
  { key: "memory_summary", label: "内存摘要" },
];

// ── 取数（挂载 / 成员变化时重取；不缓存会话——命令无状态，见 Rust 侧 C2 注记）──

function useProcessEvidence(
  reportRoot: string,
  processesPath: string | null,
  detailPaths: string[],
): { data: ProcessEvidence | null; loading: boolean; error: string } {
  const [data, setData] = useState<ProcessEvidence | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  // 依赖用内容签名（内联数组每次渲染都是新引用，直接当依赖会无限重取）
  const key = useMemo(
    () => processesPath + "\u0000" + detailPaths.join("\u0001"),
    [processesPath, detailPaths],
  );

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError("");
    loadProcessEvidence(reportRoot, processesPath, detailPaths)
      .then((d) => {
        if (alive) setData(d);
      })
      .catch((e: unknown) => {
        if (alive) setError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- key 是上面的内容签名
  }, [reportRoot, key]);

  return { data, loading, error };
}

// ── 内存分页装载器（VirtualTable 契约是「分页 + 排序 + 筛选」，此处数据已在内存）──
//
// 排序/筛选在**全量**上做再切片——只对当前页排序会得出「页内有序、全局乱序」的错结果。

function inMemoryLoader(rows: ProcessRow[]): PageLoader {
  const flat = rows.map((r) => ({
    pid: String(r.pid),
    name: r.name,
    ppid: String(r.ppid),
    path: r.path,
    command_line: r.command_line,
    detail: r.is_detail ? "有" : "",
    dump: r.is_dump ? "有" : "",
  }));
  const numeric = new Set(["pid", "ppid"]);
  return async (offset, limit, sorts, _filters, globalSearch) => {
    let view = flat;
    const q = (globalSearch ?? "").trim().toLowerCase();
    if (q) {
      view = view.filter((r) => Object.values(r).some((v) => v.toLowerCase().includes(q)));
    }
    const s = sorts[0];
    if (s) {
      const { column, direction } = s;
      view = [...view].sort((a, b) => {
        const av = a[column as keyof typeof a] ?? "";
        const bv = b[column as keyof typeof b] ?? "";
        const cmp = numeric.has(column)
          ? Number(av) - Number(bv)
          : av.localeCompare(bv, "zh-Hans-CN");
        return direction === "desc" ? -cmp : cmp;
      });
    }
    return { rows: view.slice(offset, offset + limit), total: view.length };
  };
}

const COLUMNS: ColumnDef<Record<string, string>>[] = [
  { accessorKey: "pid", header: "PID", size: 80 },
  { accessorKey: "name", header: "进程名", size: 160 },
  { accessorKey: "ppid", header: "父 PID", size: 80 },
  { accessorKey: "detail", header: "详情", size: 60 },
  { accessorKey: "dump", header: "转储", size: 60 },
  { accessorKey: "path", header: "路径", size: 260 },
  { accessorKey: "command_line", header: "命令行", size: 320 },
];

// ── Component ──

export function ProcessViewRenderer({ source, reportRoot }: ProcessViewRendererProps) {
  // members 用 useMemo 固定引用：它是下面两个 useMemo 的依赖，内联 `?? []`
  // 每次渲染都是新数组 → 依赖恒变（react-hooks/exhaustive-deps 会告警，且真会重复取数）。
  const members = useMemo(() => source.files ?? [], [source.files]);
  const processesPath = members.find((m) => fileName(m.path) === PROCESS_LIST_NAME)?.path ?? null;
  const detailPaths = useMemo(
    () => members.filter((m) => isDetailMember(m.path)).map((m) => m.path),
    [members],
  );

  const { data, loading, error } = useProcessEvidence(reportRoot, processesPath, detailPaths);
  const [selectedPid, setSelectedPid] = useState<number | null>(null);

  // 默认选中第一个「有详情」的进程——打开即有内容，不必先点一行。
  useEffect(() => {
    if (selectedPid !== null || !data) return;
    const first = data.processes.find((p) => p.is_detail);
    if (first) setSelectedPid(first.pid);
  }, [data, selectedPid]);

  const loader = useMemo(() => inMemoryLoader(data?.processes ?? []), [data]);

  if (loading) return <LoadingState text="读取进程证据…" />;
  if (error) return <ErrorBanner error={error} />;
  if (!data) return null;

  const missing = data.detail_members - data.detail_loaded;
  const detail = selectedPid !== null ? data.details[selectedPid] : undefined;

  return (
    <div className="flex flex-col h-full min-h-0">
      <header className="flex items-center gap-2 border-b px-4 py-2 shrink-0 text-xs text-muted-foreground">
        <Workflow className="size-4" />
        <span className="font-medium text-foreground">{source.label}</span>
        <span className="font-mono truncate">{source.path}</span>
        <span className="shrink-0 px-1.5 py-0.5 rounded bg-muted border">🔗 进程证据（主从联动）</span>
        <span className="text-border shrink-0">|</span>
        <span className="shrink-0">{data.processes.length} 个进程</span>
        <span className="shrink-0">{data.detail_loaded} 份详情</span>
        {missing > 0 && (
          <span className="shrink-0 flex items-center gap-1 text-amber-600">
            <AlertTriangle className="size-3.5" />
            声明 {data.detail_members} 份，缺 {missing} 份
          </span>
        )}
      </header>

      <div className="flex-1 flex min-h-0">
        {/* 左：清单 */}
        <div className="flex-1 min-w-0 border-r">
          {data.processes.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-full gap-2 text-muted-foreground">
              <Activity className="size-6" />
              <p className="text-sm">本包无进程清单（{PROCESS_LIST_NAME}）</p>
            </div>
          ) : (
            <VirtualTable
              columns={COLUMNS}
              loadPage={loader}
              pageSize={PAGE_SIZE_ALL_ROWS}
              reloadDeps={[data]}
              onRowClick={(row) => setSelectedPid(Number(row.pid))}
              isRowSelected={(row) => Number(row.pid) === selectedPid}
            />
          )}
        </div>

        {/* 右：详情（按 pid 挂载） */}
        <div className="w-[42%] shrink-0 overflow-auto min-h-0">
          {selectedPid === null ? (
            <div className="flex flex-col items-center justify-center h-full gap-2 text-muted-foreground">
              <Network className="size-6" />
              <p className="text-sm">点击左侧任一进程查看详情</p>
            </div>
          ) : detail === undefined ? (
            <div className="p-4 text-sm text-muted-foreground">
              进程 {selectedPid} 无详情成员（清单 is_detail 列为空，或该详情未随包）
            </div>
          ) : (
            <DetailPanel pid={selectedPid} detail={detail} />
          )}
        </div>
      </div>
    </div>
  );
}

// ── 详情面板（通用分节：形状不锁，有什么渲染什么）──

function DetailPanel({ pid, detail }: { pid: number; detail: Record<string, unknown> }) {
  const identity = ["name", "path", "command_line"].filter((k) => typeof detail[k] === "string");
  return (
    <div className="p-3 space-y-4 text-xs">
      <div>
        <div className="font-medium text-sm mb-1">
          PID {pid}
          {typeof detail.name === "string" && <span className="ml-2">{detail.name}</span>}
        </div>
        {identity
          .filter((k) => k !== "name")
          .map((k) => (
            <div key={k} className="flex gap-2">
              <span className="text-muted-foreground w-24 shrink-0">{k}</span>
              <span className="font-mono break-all">{String(detail[k])}</span>
            </div>
          ))}
      </div>
      {SECTIONS.map((s) => (
        <Section key={s.key} label={s.label} value={detail[s.key]} />
      ))}
    </div>
  );
}

function Section({ label, value }: { label: string; value: unknown }) {
  if (value === undefined || value === null) return null;
  if (Array.isArray(value)) {
    if (value.length === 0) {
      return (
        <div>
          <SectionTitle label={label} count={0} />
          <p className="text-muted-foreground pl-1">无</p>
        </div>
      );
    }
    // 元素是对象 → 按「首行的键」出列（tolerant：不假设固定列集）
    const first = value[0];
    if (first && typeof first === "object" && !Array.isArray(first)) {
      const cols = Object.keys(first as Record<string, unknown>).slice(0, 6);
      return (
        <div>
          <SectionTitle label={label} count={value.length} />
          <div className="overflow-auto max-h-64 border rounded">
            <table className="w-full text-[11px]">
              <thead className="bg-muted/50">
                <tr>
                  {cols.map((c) => (
                    <th key={c} className="text-left px-1.5 py-0.5 font-normal text-muted-foreground">
                      {c}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {(value as Record<string, unknown>[]).slice(0, 200).map((row, i) => (
                  <tr key={i} className="border-t">
                    {cols.map((c) => (
                      <td key={c} className="px-1.5 py-0.5 font-mono whitespace-nowrap">
                        {fmtCell(row[c])}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {value.length > 200 && (
            <p className="text-muted-foreground mt-1">仅显示前 200 条（共 {value.length} 条）</p>
          )}
        </div>
      );
    }
    return (
      <div>
        <SectionTitle label={label} count={value.length} />
        <ul className="font-mono break-all space-y-0.5">
          {(value as unknown[]).slice(0, 200).map((v, i) => (
            <li key={i}>{fmtCell(v)}</li>
          ))}
        </ul>
        {value.length > 200 && (
          <p className="text-muted-foreground mt-1">仅显示前 200 条（共 {value.length} 条）</p>
        )}
      </div>
    );
  }
  if (typeof value === "object") {
    return (
      <div>
        <SectionTitle label={label} />
        <div className="space-y-0.5">
          {Object.entries(value as Record<string, unknown>).map(([k, v]) => (
            <div key={k} className="flex gap-2">
              <span className="text-muted-foreground w-32 shrink-0 truncate">{k}</span>
              <span className="font-mono break-all">{fmtCell(v)}</span>
            </div>
          ))}
        </div>
      </div>
    );
  }
  return (
    <div>
      <SectionTitle label={label} />
      <p className="font-mono pl-1">{fmtCell(value)}</p>
    </div>
  );
}

function SectionTitle({ label, count }: { label: string; count?: number }) {
  return (
    <div className="font-medium mb-1">
      {label}
      {count !== undefined && <span className="text-muted-foreground ml-1">({count})</span>}
    </div>
  );
}

function fmtCell(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}

// detailPid 在本组件里由 pipelines 层复用（同一判据单源），此处再导出供测试断言。
export { detailPid };
