// ── 自定义滚动条（纯数学计算，不受 33M px 浏览器限制）──
// viewportHeight 视口高度、totalHeight 总内容高度
// scrollTop 由外部管理，通过 onScroll 回调通知滚动

import { useCallback, useRef } from "react";

interface CustomScrollbarProps {
  totalHeight: number;
  viewportHeight: number;
  scrollTop: number;
  onScroll: (scrollTop: number) => void;
}

export function CustomScrollbar({
  totalHeight,
  viewportHeight,
  scrollTop,
  onScroll,
}: CustomScrollbarProps) {
  // ── 所有 hook 必须在 early return 之前，否则 data-loaded 时 hook 数量突变 ──
  const thumbRef = useRef<HTMLDivElement>(null);
  const maxScrollTop = totalHeight - viewportHeight;

  const thumbSize = maxScrollTop > 0 && viewportHeight > 0
    ? Math.max(16, (viewportHeight / totalHeight) * viewportHeight)
    : 16;
  const maxThumbTop = Math.max(0, viewportHeight - thumbSize);
  const thumbTop = maxScrollTop > 0
    ? (scrollTop / maxScrollTop) * maxThumbTop
    : 0;

  const handleThumbMouseDown = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();

      const startY = e.clientY;
      const startThumbTop = thumbTop;

      const handleMouseMove = (me: MouseEvent) => {
        const delta = me.clientY - startY;
        const rawRatio = (startThumbTop + delta) / Math.max(maxThumbTop, 1);
        const ratio = Math.max(0, Math.min(1, rawRatio));
        onScroll(ratio * maxScrollTop);
      };

      const handleMouseUp = () => {
        document.removeEventListener("mousemove", handleMouseMove);
        document.removeEventListener("mouseup", handleMouseUp);
      };

      document.addEventListener("mousemove", handleMouseMove);
      document.addEventListener("mouseup", handleMouseUp);
    },
    [thumbTop, maxThumbTop, maxScrollTop, onScroll],
  );

  const handleTrackClick = useCallback(
    (e: React.MouseEvent) => {
      if (e.target === thumbRef.current) return;
      const rect = e.currentTarget.getBoundingClientRect();
      const ratio = (e.clientY - rect.top) / viewportHeight;
      onScroll(Math.max(0, Math.min(1, ratio)) * maxScrollTop);
    },
    [viewportHeight, maxScrollTop, onScroll],
  );

  // 无滚动需求时渲染空栏位（不破坏 hook 计数）
  if (maxScrollTop <= 0 || viewportHeight <= 0) {
    return <div className="shrink-0" style={{ width: 14 }} />;
  }

  return (
    <div
      className="shrink-0 relative cursor-pointer group"
      style={{ width: 14 }}
      onMouseDown={handleTrackClick}
    >
      {/* Track */}
      <div className="absolute inset-y-0 left-1/2 -translate-x-1/2 w-1 rounded-full bg-border/15 group-hover:bg-border/25 transition-colors" />
      {/* Thumb */}
      <div
        ref={thumbRef}
        className="absolute left-[2px] right-[2px] rounded-full bg-foreground/40 hover:bg-foreground/60 active:bg-foreground/75 cursor-pointer transition-colors"
        style={{
          top: thumbTop,
          height: thumbSize,
        }}
        onMouseDown={handleThumbMouseDown}
      />
    </div>
  );
}
