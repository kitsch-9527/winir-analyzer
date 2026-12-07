import { useOverflow } from "~/hooks/use-overflow";
import {
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from "~/components/ui/hover-card";

/**
 * 悬浮全文上限（字符）。超长文本在悬浮框内滚动查看（max-h 内部 overflow-auto），
 * 不再像旧 tooltip 一样整体糊屏——因此上限从 1024 放宽到 20000；
 * 超过 20000 的巨型值（如 64KB hexdump）仍不弹，避免 DOM 膨胀。
 * 历史：1024 上限出自 docs/superpowers/specs/2026-09-20-sqlite-value-decoding-design.md §5.1，
 * 2026-10-05 悬浮框改为可交互 HoverCard（可移入滚动）后放宽。
 */
export const TOOLTIP_MAX_CHARS = 20000;

/** 是否该弹全文悬浮：既要真的溢出，也不能大到糊 DOM。抽成纯函数以便单测。 */
export function shouldShowTooltip(
  overflows: boolean,
  length: number,
  maxChars: number = TOOLTIP_MAX_CHARS,
): boolean {
  return overflows && length <= maxChars;
}

export interface TruncatedWithTooltipProps {
  children: string;
  className?: string;
  /** Optional: override tooltip content (defaults to children) */
  tooltipContent?: string;
  /** Tooltip side (default: "top") */
  side?: "top" | "bottom" | "left" | "right";
  /**
   * Optional: constrain the span's max-width so overflow detection works
   * even when the parent provides unbounded room (e.g., min-width:max-content).
   * Pass in px values.
   */
  maxWidth?: number;
  /** 超过这个字符数就不弹悬浮（默认 TOOLTIP_MAX_CHARS） */
  tooltipMaxChars?: number;
}

export function TruncatedWithTooltip({
  children,
  className = "",
  tooltipContent,
  side = "top",
  maxWidth,
  tooltipMaxChars = TOOLTIP_MAX_CHARS,
}: TruncatedWithTooltipProps) {
  const { ref, overflows } = useOverflow<HTMLSpanElement>([children]);

  const span = (
    <span
      ref={ref}
      className={`block truncate ${className}`.trim()}
      style={maxWidth != null ? { maxWidth: `${maxWidth}px` } : undefined}
    >
      {children}
    </span>
  );

  if (!shouldShowTooltip(overflows, children.length, tooltipMaxChars)) return span;

  return (
    <HoverCard openDelay={200} closeDelay={100}>
      <HoverCardTrigger asChild>
        {span}
      </HoverCardTrigger>
      <HoverCardContent side={side}>
        <p className="max-h-[min(60vh,420px)] max-w-[500px] overflow-auto overscroll-contain whitespace-pre-wrap break-all font-mono text-xs leading-relaxed">
          {tooltipContent ?? children}
        </p>
      </HoverCardContent>
    </HoverCard>
  );
}
