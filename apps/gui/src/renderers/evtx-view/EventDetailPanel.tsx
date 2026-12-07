// ── 事件详情面板（v2：常规 | 详细信息 两页签）──
// 「常规」= 头部属性行 + 描述正文（独立复制钮）+ EventData 键值表；
// 「详细信息」= 页签内切换 [友好视图 | XML 视图]。
// 高度与收起由父级 ResizablePanel 控制（拖拽/双击复位/持久化都在 index.tsx）。
// 级别文案/颜色来自 ~/lib/evtx-levels（「信息」= 4）。

import { useMemo, useState } from "react";
import type { EventDetail } from "~/pipelines/evtx-analysis";
import { CodeView } from "~/components/CodeView";
import { copyText } from "~/lib/clipboard";
import { reindentXml } from "~/lib/xml-format";
import { levelColor, levelName } from "~/lib/evtx-levels";

export interface EventDetailPanelProps {
  detail: EventDetail | null;
  loading: boolean;
  collapsed: boolean;
  onToggleCollapse: () => void;
}

type DetailTab = "general" | "info";
type InfoView = "friendly" | "xml";

const NO_MESSAGE_HINT =
  "未找到该事件的格式化描述（消息库未覆盖该提供程序），可查看『详细信息 → 友好视图』中的原始数据";

// ── 小部件 ──

/** 复制按钮：点击复制 text，成功后短暂显示「✓ 已复制」。 */
function CopyButton({ text, className = "" }: { text: string; className?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={async () => {
        if (await copyText(text)) {
          setCopied(true);
          setTimeout(() => setCopied(false), 1200);
        }
      }}
      className={`rounded border border-border bg-background px-2 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-accent ${className}`}
    >
      {copied ? "✓ 已复制" : "⧉ 复制"}
    </button>
  );
}

/** 键值行（分组键值表）。 */
function KvRow({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <>
      <span className="text-right whitespace-nowrap text-muted-foreground">{label}</span>
      <span className={`break-all ${mono ? "font-mono text-xs" : ""}`}>{value}</span>
    </>
  );
}

/** 分组标题（友好视图）。 */
function GroupTitle({ children }: { children: React.ReactNode }) {
  return (
    <div className="text-[11px] font-semibold tracking-wide text-muted-foreground/80 uppercase">
      {children}
    </div>
  );
}

/** 值 → 展示串：标量原样，嵌套对象/数组 JSON 化（杜绝 [object Object] 上屏）。 */
function eventDataValueText(v: unknown): string {
  if (v == null) return "";
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  return JSON.stringify(v);
}

/** {"#attributes":{"Name":"X"},...} → "X"（无命名返回 null）。 */
function dataElementName(el: unknown): string | null {
  if (el && typeof el === "object" && !Array.isArray(el)) {
    const attrs = (el as Record<string, unknown>)["#attributes"];
    if (attrs && typeof attrs === "object" && !Array.isArray(attrs)) {
      const name = (attrs as Record<string, unknown>).Name;
      if (typeof name === "string" && name) return name;
    }
  }
  return null;
}

/** evtx 包装叶子 {"$":"v"} / {"#text":"v"} → "v"；其余原样返回。 */
function elementLeaf(el: unknown): unknown {
  if (el && typeof el === "object" && !Array.isArray(el)) {
    const o = el as Record<string, unknown>;
    if ("$" in o) return o.$;
    if ("#text" in o) return o["#text"];
  }
  return el;
}

/**
 * 解析 event_data JSON → 键值行。落库有两种形态（上游 parser 把 EventData 子树
 * 原样序列化存列，供消息替换回读，GUI 侧只做展示归一）：
 * - evtx 0.12 现代事件：扁平对象 {"SubjectUserSid":"S-1-5-..."} —— 键值直出；
 * - 经典事件：{"Data":{"#text":["v1",...]}} 或 {"Data":[{"#attributes":{"Name":"N"},"$":"v"},...]}
 *   —— 复合 "Data" 拆行展示（命名值用 Name 属性，未命名值逐行 "Data"，同 Windows 事件查看器），
 *      其余键（Binary 等）原样输出。
 * 任意嵌套残值一律 JSON 化。顶层非对象 → null（由调用方降级为高亮 JSON 块）。
 */
function parseEventDataRows(json: string | null): [string, string][] | null {
  if (!json) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;

  const rows: [string, string][] = [];
  for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
    // XML 属性包装键（#attributes 等）不是数据，不上屏
    if (k.startsWith("#") || k.startsWith("@")) continue;
    if (k === "Data" && v != null && typeof v === "object") {
      // 经典复合形态：{"#text":[...]} / {"#text":"v"} / [元素数组]，统一拆成多行
      const wrapped = v as Record<string, unknown>;
      const items = Array.isArray(v)
        ? v
        : Array.isArray(wrapped["#text"])
          ? (wrapped["#text"] as unknown[])
          : [elementLeaf(v)];
      for (const el of items) {
        rows.push([dataElementName(el) ?? "Data", eventDataValueText(elementLeaf(el))]);
      }
      continue;
    }
    rows.push([k, eventDataValueText(v)]);
  }
  return rows;
}

function formatJson(s: string): string {
  try {
    return JSON.stringify(JSON.parse(s), null, 2);
  } catch {
    return s;
  }
}

/** EventData 键值表：点击值即复制，成功后角标提示。 */
function EventDataTable({ json, title = "EventData" }: { json: string | null; title?: string }) {
  const [copied, setCopied] = useState(false);
  const rows = parseEventDataRows(json);
  if (!rows || rows.length === 0) return null;

  const handleCopy = async (v: string) => {
    if (await copyText(v)) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
    }
  };

  return (
    <div>
      <div className="flex items-baseline gap-2 px-4 pt-2 pb-1">
        <span className="text-[11.5px] font-semibold text-foreground/70">{title}</span>
        <span className="text-[11px] text-muted-foreground">
          {copied ? "✓ 已复制" : "点击值即可复制"}
        </span>
      </div>
      <table className="mx-4 mb-2 w-[calc(100%-2rem)] border-collapse text-xs">
        <tbody>
          {rows.map(([k, v], i) => (
            // 经典事件未命名 Data 拆行后标签重复，key 不能只用 k
            <tr key={`${k}:${i}`}>
              <th className="w-[210px] border border-border/60 bg-muted/60 px-3 py-1 text-left font-semibold text-muted-foreground">
                {k}
              </th>
              <td
                className="cursor-copy break-all border border-border/60 px-3 py-1 hover:bg-primary/5"
                title="点击复制"
                onClick={() => handleCopy(v)}
              >
                {v}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** EventData 非扁平对象时的高亮 JSON 块（CodeView 提供行号/复制/截断）。
 *  默认限高 max-h-44（常规/友好页随页面滚动）；XML 降级视图传入 flex-1 占满剩余高度。 */
function EventDataJsonBlock({
  json,
  className = "max-h-44",
}: {
  json: string;
  className?: string;
}) {
  return <CodeView code={formatJson(json)} language="json" className={className} />;
}

// ── 主组件 ──

export function EventDetailPanel({
  detail,
  loading,
  collapsed,
  onToggleCollapse,
}: EventDetailPanelProps) {
  const [tab, setTab] = useState<DetailTab>("general");
  const [infoView, setInfoView] = useState<InfoView>("friendly");

  return (
    <div className="flex h-full min-h-0 flex-col border-t bg-muted/30">
      {/* Tab bar */}
      <div className="flex shrink-0 items-center border-b bg-background px-3">
        <button
          type="button"
          onClick={() => setTab("general")}
          className={`border-b-2 px-3 py-1.5 text-xs transition-colors ${
            tab === "general"
              ? "border-primary font-medium text-primary"
              : "border-transparent text-muted-foreground hover:text-foreground"
          }`}
        >
          ◧ 常规
        </button>
        <button
          type="button"
          onClick={() => setTab("info")}
          className={`border-b-2 px-3 py-1.5 text-xs transition-colors ${
            tab === "info"
              ? "border-primary font-medium text-primary"
              : "border-transparent text-muted-foreground hover:text-foreground"
          }`}
        >
          ⚙ 详细信息
        </button>
        {tab === "info" && (
          <div className="ml-3 inline-flex overflow-hidden rounded-md border border-border text-[11px]">
            {(["friendly", "xml"] as InfoView[]).map((v) => (
              <button
                key={v}
                type="button"
                onClick={() => setInfoView(v)}
                className={`px-2.5 py-0.5 transition-colors ${
                  infoView === v
                    ? "bg-muted font-semibold text-foreground"
                    : "text-muted-foreground hover:text-foreground"
                } ${v === "xml" ? "border-l border-border" : ""}`}
              >
                {v === "friendly" ? "友好视图" : "XML 视图"}
              </button>
            ))}
          </div>
        )}
        <span className="ml-auto text-[11px] text-muted-foreground">
          {detail ? `Record ID ${detail.event_record_id} · ${detail.channel ?? "—"}` : "选择事件后显示 Record ID"}
        </span>
        <button
          type="button"
          onClick={onToggleCollapse}
          className="ml-2 rounded px-1.5 py-0.5 text-[11.5px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        >
          {collapsed ? "▾ 展开" : "▴ 收起"}
        </button>
      </div>

      {/* Body */}
      {!collapsed && (
        <div className="min-h-0 flex-1 overflow-auto">
          {detail ? (
            tab === "general" ? (
              <GeneralTab detail={detail} />
            ) : infoView === "friendly" ? (
              <FriendlyTab detail={detail} />
            ) : (
              <XmlTab detail={detail} />
            )
          ) : (
            <div className="flex h-full items-center justify-center text-xs text-muted-foreground">
              {loading ? "加载中..." : "选择一条事件查看详情"}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ── 页签内容 ──

/** 「常规」：头部属性 + 描述正文 + EventData 键值表。 */
function GeneralTab({ detail }: { detail: EventDetail }) {
  const badge = detail.level;
  return (
    <div className="pb-3">
      <div className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 px-4 pt-2.5 text-xs">
        <span className="text-right whitespace-nowrap text-muted-foreground">来源</span>
        <span>
          <b className="font-semibold">{detail.provider_name ?? "—"}</b>
          {" · 事件 ID: "}
          <b className="font-semibold">{detail.event_id ?? "—"}</b>
          {" · 级别: "}
          <span className="font-semibold" style={{ color: levelColor(badge ?? undefined) }}>
            {levelName(badge ?? undefined)}
            {badge != null && badgeNameSuffix(badge)}
          </span>
        </span>
        <span className="text-right whitespace-nowrap text-muted-foreground">时间</span>
        <span>
          {detail.timestamp ?? "—"}
          {" · 计算机: "}
          {detail.computer ?? "—"}
          {" · 用户: "}
          {detail.user_name || "—"}
          {" · 任务类别: "}
          {detail.task_category ?? "—"}
        </span>
      </div>

      <div className="relative mx-4 mt-2">
        <div className="rounded-lg border border-border/60 bg-muted/40 px-3 py-2 text-[13px] leading-relaxed break-all whitespace-pre-wrap">
          {detail.message ?? NO_MESSAGE_HINT}
        </div>
        {detail.message && (
          <CopyButton text={detail.message} className="absolute top-1.5 right-2" />
        )}
      </div>

      {detail.event_data ? (
        parseEventDataRows(detail.event_data) ? (
          <EventDataTable json={detail.event_data} />
        ) : (
          <div className="px-4 pt-2">
            <div className="text-[11.5px] font-semibold text-foreground/70">EventData</div>
            <EventDataJsonBlock json={detail.event_data} />
          </div>
        )
      ) : null}
    </div>
  );
}

/** 级别后缀：非标准名时补充 Level N。 */
function badgeNameSuffix(level: number): string {
  return ` (Level ${level})`;
}

/** 「详细信息 → 友好视图」：分组键值表（无描述行——描述已归属「常规」页）。 */
function FriendlyTab({ detail }: { detail: EventDetail }) {
  return (
    <div className="space-y-1 px-4 pb-3 pt-2 text-xs">
      <GroupTitle>事件详情</GroupTitle>
      <div className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-0.5 pt-1">
        <KvRow label="事件 ID" value={detail.event_id != null ? String(detail.event_id) : "—"} />
        <KvRow
          label="级别"
          value={`${levelName(detail.level ?? undefined)}${
            detail.level != null ? ` (Level ${detail.level})` : ""
          }`}
        />
        <KvRow label="时间" value={detail.timestamp ?? "—"} />
        <KvRow label="任务类别" value={detail.task_category ?? "—"} />
        <KvRow
          label="关键字"
          value={
            detail.keywords_name ?? detail.keywords ?? "—"
          }
        />
        <KvRow label="操作码" value={detail.opcode ?? "—"} />
      </div>

      <GroupTitle>系统</GroupTitle>
      <div className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-0.5 pt-1">
        <KvRow
          label="进程 ID"
          value={
            detail.process_id != null
              ? `0x${detail.process_id.toString(16)} (${detail.process_id})`
              : "—"
          }
          mono
        />
        <KvRow
          label="线程 ID"
          value={
            detail.thread_id != null
              ? `0x${detail.thread_id.toString(16)} (${detail.thread_id})`
              : "—"
          }
          mono
        />
        <KvRow label="计算机" value={detail.computer ?? "—"} />
        <KvRow label="日志" value={detail.channel ?? "—"} />
        <KvRow label="提供程序" value={detail.provider_name ?? "—"} />
        <KvRow label="提供程序 GUID" value={detail.provider_guid ?? "—"} mono />
      </div>

      {detail.user_name && (
        <>
          <GroupTitle>帐户</GroupTitle>
          <div className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-0.5 pt-1">
            <KvRow label="帐户名" value={detail.user_name} />
            <KvRow label="用户 SID" value={detail.user_sid ?? "—"} mono />
            <KvRow label="活动 ID" value={detail.activity_id ?? "—"} mono />
            <KvRow label="相关活动 ID" value={detail.related_activity_id ?? "—"} mono />
          </div>
        </>
      )}

      {detail.event_data && (
        parseEventDataRows(detail.event_data) ? (
          <div className="pt-1">
            <EventDataTable json={detail.event_data} title="事件数据" />
          </div>
        ) : (
          <div className="pt-1">
            <GroupTitle>事件数据</GroupTitle>
            <EventDataJsonBlock json={detail.event_data} />
          </div>
        )
      )}
    </div>
  );
}

/** 「详细信息 → XML 视图」：raw_xml 高亮 + 行号 + 复制；未包含 XML 时降级。 */
function XmlTab({ detail }: { detail: EventDetail }) {
  const reindented = useMemo(
    () => (detail.raw_xml ? reindentXml(detail.raw_xml) : ""),
    [detail.raw_xml],
  );

  if (detail.raw_xml) {
    return (
      <div className="flex h-full min-h-0 flex-col p-3">
        <CodeView
          code={reindented}
          language="markup"
          label={`raw_xml · ${reindented.split("\n").length.toLocaleString()} 行`}
          className="min-h-0 flex-1"
        />
      </div>
    );
  }

  // 降级：解析时未勾选「包含原始 XML」——布局与 raw_xml 分支同构，EventData 块跟随面板高度伸缩
  return (
    <div className="flex h-full min-h-0 flex-col p-3">
      <div className="shrink-0 rounded-lg border border-dashed border-amber-300 bg-amber-50 px-3 py-2 text-xs leading-relaxed text-amber-800 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-200">
        ⚠ 解析时未包含原始 XML —— 重新分析并勾选「包含原始 XML」后可用。
        {detail.event_data ? "下方仍可查看已解析的 EventData。" : ""}
      </div>
      {detail.event_data && (
        <EventDataJsonBlock json={detail.event_data} className="mt-2 min-h-0 flex-1" />
      )}
      {!detail.event_data && (
        <div className="mt-2 text-xs text-muted-foreground">无可用数据</div>
      )}
    </div>
  );
}

export default EventDetailPanel;
