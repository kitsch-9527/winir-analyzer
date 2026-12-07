import { TruncatedWithTooltip } from "~/components/ui/truncated-with-tooltip";

/**
 * CSV 表格单元格文本：内容被截断（显示不完整）时，悬浮显示完整字段。
 *
 * 复用 TruncatedWithTooltip（基于 useOverflow：仅当 scrollWidth > clientWidth
 * 时才挂 Tooltip，未溢出时为普通 span，零 tooltip 开销）。
 *
 * 关键：单元格容器是 flex items-center，内部 span 必须 flex-1 min-w-0 才能
 * 撑满容器宽度，否则 span 收缩到内容宽度、溢出检测永远不触发。
 */
export function CsvCellText({ value, className = "" }: { value: string; className?: string }) {
  return (
    <TruncatedWithTooltip
      className={`flex-1 min-w-0 ${className}`.trim()}
      side="top"
    >
      {value}
    </TruncatedWithTooltip>
  );
}

export default CsvCellText;
