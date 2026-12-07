import { useEffect, useRef, useState } from "react";
import { subscribeFileDrop, type FileDropEvent, type FileDropPosition } from "~/lib/file-drop";

export interface UseFileDropOptions {
  /** 落盘（drop）时回调，paths 至少一个。 */
  onDrop: (paths: string[], position?: FileDropPosition) => void;
}

/**
 * 订阅窗口级原生文件拖拽；返回「拖拽悬停中」（给 UI 高亮）。
 *
 * 三个必须点（详见 docs/superpowers/research/2026-09-20-file-drag-drop-path-research.md §4.3）：
 * 1. 订阅只建一次（deps=[]），回调经 ref 读最新闭包，避免每次重渲染反复订阅/解绑；
 * 2. `disposed` 标志覆盖 StrictMode 双挂载与「subscribe 的 promise 晚于卸载 resolve」的竞态；
 * 3. `over` 是每帧级高频事件，**禁止**在其中 setState（否则拖拽期间整页重渲染）。
 */
export function useFileDrop({ onDrop }: UseFileDropOptions): boolean {
  const [dragActive, setDragActive] = useState(false);
  const onDropRef = useRef(onDrop);
  onDropRef.current = onDrop;

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;

    const handle = (event: FileDropEvent) => {
      if (event.kind === "over") return; // 高频：绝不 setState
      if (event.kind === "enter") {
        setDragActive(true);
        return;
      }
      setDragActive(false); // leave / drop
      if (event.kind === "drop" && event.paths.length > 0) {
        onDropRef.current(event.paths, event.position);
      }
    };

    void subscribeFileDrop(handle).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  return dragActive;
}
