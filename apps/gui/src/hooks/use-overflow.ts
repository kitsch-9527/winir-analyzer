import { useRef, useState, useLayoutEffect, useEffect, useCallback } from "react";

/**
 * Detects whether an element's content overflows its container.
 *
 * Must be paired with CSS `truncate` (or equivalent `overflow:hidden + text-overflow:ellipsis + white-space:nowrap`)
 * on the element receiving `ref`, otherwise `scrollWidth === clientWidth` and overflow is never detected.
 *
 * ```tsx
 * const { ref, overflows } = useOverflow<HTMLSpanElement>();
 * // ...
 * <span ref={ref} className="truncate">...</span>
 * ```
 */
export function useOverflow<T extends HTMLElement>(
  deps?: React.DependencyList,
): { ref: React.MutableRefObject<T | null>; overflows: boolean } {
  // 显式 MutableRefObject：React 18 的 useRef<T|null>(null) 会被注释成 RefObject（readonly current），
  // 而 JSX 元素 ref 又按 (T) 校验，类型不匹配。退回 MutableRefObject 后可直接挂到元素上。
  const ref = useRef<T | null>(null) as React.MutableRefObject<T | null>;
  const [overflows, setOverflows] = useState(false);

  const check = useCallback(() => {
    const el = ref.current;
    if (el) {
      setOverflows(el.scrollWidth > el.clientWidth);
    }
  }, []);

  // Initial measurement
  useLayoutEffect(() => {
    check();
  }, [check]);

  // ResizeObserver
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;

    const ro = new ResizeObserver(() => check());
    ro.observe(el);
    return () => ro.disconnect();
  }, [check]);

  // Re-check when deps change
  useEffect(() => {
    check();
    // 豁免：本 hook 的 API 契约即"调用方传 deps 控制复查时机"（见 JSDoc 用法），
    // 非字面量数组是设计使然而非疏漏；check 为 useCallback([]) 稳定引用，
    // 并入依赖只产生等效重跑，无可修之处。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps ?? []);

  return { ref, overflows };
}