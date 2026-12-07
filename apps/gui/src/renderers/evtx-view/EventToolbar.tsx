// ── 事件查看器工具栏（v2）──
// 视图切换 + 全文搜索（唯一搜索入口，OR/AND 组合）+ 筛选对话框入口 +
// 快速预设菜单 + 双计数（筛选结果 / 总量）+ 重新分析。
// 筛选 chips 在 FilterChips（工具栏下方独立行）。

import { useMemo, useState } from "react";
import { BarChart3, RefreshCw, Table2 } from "lucide-react";
import { Button } from "~/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "~/components/ui/dropdown-menu";
import type { EventsFilters } from "~/pipelines/evtx-analysis";

export type EvtxView = "table" | "stats";

// ── 预设菜单 ──
// 两组：「场景规则」= evtx-tools 规则仓库收编（2026-10-05 用户拍板），按各规则
// channels/event_ids 转为筛选预设（event_ids 走 Win 语法筛选）；「快速搜索」=
// 原有关键字预设。打开菜单时按当前文件通道（AnalysisMeta.channels）匹配：
// 匹配的规则预设排前并带 ✓ 通道标识——「按 channels 进行预设显示」。

export interface QuickPreset {
  label: string;
  filters: EventsFilters;
  /** 适用通道（场景规则预设带，用于与当前文件通道匹配显示） */
  channels?: string[];
}

/** 场景规则预设（源自 evtx-tools/rules 的 8 条中的 7 条；web.yaml 仅 provider
 *  LIKE 无事件 ID，现有筛选无法表达，不收编）。 */
const SCENE_PRESETS: QuickPreset[] = [
  {
    label: "🛡 安全审计",
    filters: { event_ids: "4624,4625,4648,4672,4720,4728,4732,4776,1102" },
    channels: ["Security"],
  },
  {
    label: "🖥 系统异常",
    filters: { event_ids: "6008,41,1074,1001,1102,104,7031,7034,1100" },
    channels: ["System", "Security", "Application"],
  },
  {
    // 安全日志账户登录审计:4624 成功 / 4625 失败,登录类型限定
    // 2 交互 / 4 批处理 / 10 远程交互(RDP) / 11 缓存域登录 / 12 缓存远程交互。
    // LogonType 在 EventData,走 EAV 字段筛选(类型归一,数字/字符串同值)。
    label: "👤 账户登录（4624/4625 · 类型 2/4/10/11/12）",
    filters: {
      channel: "Security",
      event_ids: "4624,4625",
      event_data_fields: [
        { field: "LogonType", values: ["2", "4", "10", "11", "12"] },
      ],
    },
    channels: ["Security"],
  },
  {
    // 磁盘/文件系统健康:Disk 7 坏块/11 控制器/51 分页错误/153 IO 重试,
    // Ntfs 50 延迟写入失败/55 结构损坏,storahci 129 设备重置
    label: "💽 磁盘异常",
    filters: { event_ids: "7,11,50,51,55,129,153" },
    channels: ["System"],
  },
  {
    label: "⚙ 进程执行",
    filters: { event_ids: "4688,1,10,11,17,18" },
    channels: ["Security", "Microsoft-Windows-Sysmon/Operational"],
  },
  {
    label: "🌐 远程访问",
    filters: { event_ids: "4624,4648,4778,4779,5156,5158,1149" },
    channels: ["Security"],
  },
  {
    label: "📌 持久化分析",
    filters: { event_ids: "7045,4697,4698,4699,4700,4701,4702,7036,5617,5618,5619,5620" },
    channels: ["System", "Security"],
  },
  {
    label: "📜 PowerShell 活动",
    filters: { event_ids: "400,403,4103,4104,4105,4106,53504" },
    channels: ["Windows PowerShell", "Microsoft-Windows-PowerShell/Operational"],
  },
  {
    label: "🗄 SQL Server 审计",
    filters: { event_ids: "18456,18452,18451,18450,18453,18454,18455" },
    channels: ["Application"],
  },
];

/** 快速搜索预设（原有）。 */
const SEARCH_PRESETS: QuickPreset[] = [
  {
    label: "🔴 系统错误（Kernel-Power 41 + 6008）",
    filters: { search_text: "Kernel-Power", search_mode: "OR", levels: [2, 3] },
  },
  {
    label: "🔐 登录失败（4625）",
    filters: { search_text: "4625", search_mode: "OR" },
  },
  {
    label: "🦠 Sysmon 告警",
    filters: { search_text: "Sysmon", search_mode: "OR", levels: [2, 3] },
  },
  {
    label: "📦 服务安装（7045）",
    filters: { search_text: "7045", search_mode: "OR" },
  },
  {
    label: "👤 帐户操作（4720~4726）",
    filters: { search_text: "4720 4722 4725 4726", search_mode: "OR" },
  },
];

export interface EventToolbarProps {
  fileName: string;
  totalEvents: number;
  /** 带筛选的查询 total（无筛选时与 totalEvents 相等） */
  filteredTotal?: number;
  anomalyCount?: number;
  view: EvtxView;
  onViewChange: (view: EvtxView) => void;
  onReanalyze: () => void;
  // ── 全文搜索 ──
  searchValue: string;
  onSearchChange: (v: string) => void;
  onSearchCommit: () => void;
  searchMode: "AND" | "OR";
  onSearchModeToggle: () => void;
  // ── 筛选 ──
  activeFilterCount: number;
  onOpenFilter: () => void;
  // ── 预设 ──
  onApplyPreset: (filters: EventsFilters) => void;
  /** 当前文件通道（AnalysisMeta.channels）——场景规则预设按它匹配显示 */
  channels?: string[];
}

export function EventToolbar({
  fileName,
  totalEvents,
  filteredTotal,
  anomalyCount,
  view,
  onViewChange,
  onReanalyze,
  searchValue,
  onSearchChange,
  onSearchCommit,
  searchMode,
  onSearchModeToggle,
  activeFilterCount,
  onOpenFilter,
  onApplyPreset,
  channels = [],
}: EventToolbarProps) {
  const [presetOpen, setPresetOpen] = useState(false);
  const countText =
    filteredTotal != null && filteredTotal !== totalEvents
      ? `筛选结果 ${filteredTotal.toLocaleString()} / 共 ${totalEvents.toLocaleString()} 条`
      : `共 ${totalEvents.toLocaleString()} 条事件`;

  // 场景规则按当前文件通道匹配排序：命中的排前 + ✓ 标识
  const channelSet = useMemo(() => new Set(channels.map((c) => c.toLowerCase())), [channels]);
  const matchRank = (p: QuickPreset) =>
    p.channels?.some((c) => channelSet.has(c.toLowerCase())) ? 0 : 1;
  const scenePresets = useMemo(() => {
    if (channelSet.size === 0) return SCENE_PRESETS;
    return [...SCENE_PRESETS]
      .map((p, i) => ({ p, i }))
      .sort((a, b) => matchRank(a.p) - matchRank(b.p) || a.i - b.i)
      .map(({ p }) => p);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- channelSet 已随 channels 记忆化
  }, [channelSet]);
  const isChannelMatch = (p: QuickPreset) => matchRank(p) === 0;

  return (
    <div className="flex shrink-0 flex-wrap items-center gap-2.5 border-b bg-muted/30 px-4 py-2">
      <span className="text-sm font-semibold">📋 事件查看器</span>
      <span className="inline-flex items-center rounded bg-blue-50 px-2 py-0.5 text-xs font-medium text-blue-700">
        {fileName}
      </span>
      {anomalyCount != null && anomalyCount > 0 && (
        <span className="inline-flex items-center rounded bg-red-50 px-2 py-0.5 text-xs font-medium text-red-700">
          {anomalyCount} 个异常
        </span>
      )}

      <div className="flex items-center overflow-hidden rounded-md border border-gray-200 text-xs">
        <button
          type="button"
          onClick={() => onViewChange("table")}
          className={`flex items-center gap-1 px-2.5 py-1 transition-colors ${
            view === "table" ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-accent"
          }`}
        >
          <Table2 className="size-3.5" />
          事件列表
        </button>
        <button
          type="button"
          onClick={() => onViewChange("stats")}
          className={`flex items-center gap-1 px-2.5 py-1 transition-colors ${
            view === "stats" ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-accent"
          }`}
        >
          <BarChart3 className="size-3.5" />
          统计
        </button>
      </div>

      {/* 全文搜索（唯一入口；结构化筛选走「筛选」对话框） */}
      <div className="relative">
        <input
          type="text"
          value={searchValue}
          placeholder="全文搜索：来源 / 事件 ID / 类别 / 描述"
          onChange={(e) => onSearchChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") onSearchCommit();
          }}
          className="h-7 w-56 rounded-md border border-border bg-background pl-2 pr-6 text-xs outline-none focus:border-primary focus:ring-2 focus:ring-primary/10"
        />
        {searchValue && (
          <button
            type="button"
            aria-label="清空搜索"
            onClick={() => {
              onSearchChange("");
              onSearchCommit();
            }}
            className="absolute right-1.5 top-1/2 -translate-y-1/2 text-[10px] text-muted-foreground hover:text-foreground"
          >
            ✕
          </button>
        )}
      </div>
      <div className="flex items-center overflow-hidden rounded-full border border-border text-[11px]">
        {(["OR", "AND"] as const).map((m) => (
          <button
            key={m}
            type="button"
            onClick={() => {
              if (searchMode !== m) onSearchModeToggle();
            }}
            className={`px-2.5 py-0.5 transition-colors ${
              searchMode === m ? "bg-primary/10 font-bold text-primary" : "text-muted-foreground hover:text-foreground"
            }`}
          >
            {m}
          </button>
        ))}
      </div>

      {/* 筛选对话框入口 */}
      <button
        type="button"
        onClick={onOpenFilter}
        className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-xs transition-colors ${
          activeFilterCount > 0
            ? "border-primary/40 bg-primary/5 font-medium text-primary hover:bg-primary/10"
            : "border-border text-muted-foreground hover:bg-accent hover:text-foreground"
        }`}
      >
        ⛭ 筛选
        {activeFilterCount > 0 && <span className="font-bold">·{activeFilterCount}</span>}
      </button>

      {/* 快速预设：场景规则（按通道匹配显示）+ 快速搜索 */}
      <DropdownMenu open={presetOpen} onOpenChange={setPresetOpen}>
        <DropdownMenuTrigger asChild>
          <Button variant="outline" size="sm" type="button" className="h-7 px-2.5 text-xs">
            ⚡ 预设
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-80">
          <DropdownMenuLabel className="text-[11px] text-muted-foreground">
            场景规则{channels.length > 0 && "（✓ = 匹配当前文件通道）"}
          </DropdownMenuLabel>
          {scenePresets.map((preset, i) => (
            <DropdownMenuItem
              key={`scene-${i}`}
              onClick={() => {
                setPresetOpen(false);
                onApplyPreset({ search_mode: "OR", ...preset.filters });
              }}
              className="text-xs"
            >
              <span className="flex-1 truncate">{preset.label}</span>
              {isChannelMatch(preset) && (
                <span className="ml-2 shrink-0 rounded bg-primary/10 px-1 py-px text-[10px] font-medium text-primary">
                  ✓ 通道
                </span>
              )}
            </DropdownMenuItem>
          ))}
          <DropdownMenuSeparator />
          <DropdownMenuLabel className="text-[11px] text-muted-foreground">
            快速搜索
          </DropdownMenuLabel>
          {SEARCH_PRESETS.map((preset, i) => (
            <DropdownMenuItem
              key={`search-${i}`}
              onClick={() => {
                setPresetOpen(false);
                onApplyPreset({ search_mode: "OR", ...preset.filters });
              }}
              className="text-xs"
            >
              {preset.label}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>

      <span className="ml-auto text-xs tabular-nums text-muted-foreground">{countText}</span>
      <Button variant="outline" size="sm" type="button" onClick={onReanalyze}>
        <RefreshCw className="size-3.5 mr-1" />
        重新分析
      </Button>
    </div>
  );
}

export default EventToolbar;
