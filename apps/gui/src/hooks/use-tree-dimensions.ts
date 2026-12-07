import * as React from "react";

export function useTreeDimensions(
  ref: React.RefObject<HTMLDivElement | null>,
): { width: number; height: number } {
  const prevRef = React.useRef({ width: 0, height: 0 });
  const [dimensions, setDimensions] = React.useState({ width: 0, height: 0 });

  React.useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;

    let rafId: number | null = null;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      const w = rect.width;
      const h = rect.height;
      // 退化尺寸（首帧/折叠动画中）：下一帧重试，避免长期停在 0/1px 造成树高度异常空白
      if (w <= 1 || h <= 1) {
        if (rafId === null) rafId = requestAnimationFrame(() => { rafId = null; measure(); });
        return;
      }
      if (prevRef.current.width === w && prevRef.current.height === h) return;
      prevRef.current = { width: w, height: h };
      setDimensions({ width: w, height: h });
    };

    measure();

    const observer = new ResizeObserver(measure);
    observer.observe(el);

    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      observer.disconnect();
    };
  }, [ref]);

  return dimensions;
}
