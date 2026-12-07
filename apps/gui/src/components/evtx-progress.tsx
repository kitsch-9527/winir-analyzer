import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { listen } from "@tauri-apps/api/event";
import { Loader2 } from "lucide-react";
import type { ParseProgress } from "~/pipelines/evtx-analysis";

// ── Types ──

export interface EvtxProgressProps {
  outputDir: string;
  onDone?: () => void;
  /** 事件监听注册完成后回调——宿主用它做「先注册、后触发解析」的握手,
   *  防止 preparing 事件在监听生效前发出而被丢失(竞态)。 */
  onReady?: () => void;
}

// ── Component ──

export function EvtxProgress({ outputDir, onDone, onReady }: EvtxProgressProps) {
  const [progress, setProgress] = useState<ParseProgress | null>(null);
  const [timedOut, setTimedOut] = useState(false);
  const navigate = useNavigate();
  const hasNavigated = useRef(false);
  const onReadyRef = useRef(onReady);
  onReadyRef.current = onReady;

  useEffect(() => {
    console.log("EvtxProgress: registering listener for parse-progress, outputDir=", outputDir);
    // 30s 守护 = 「距上一条进度事件 30 秒」:每收到事件就重新计时。
    // 一次性「收到即解除」不够——preparing 事件若因竞态丢失,其后消息库
    // 加载的静默窗口仍会误报;按事件间隔计时才能覆盖任意长但活跃的解析。
    let timer: ReturnType<typeof setTimeout> | undefined;
    const rearmGuard = () => {
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(() => {
        console.warn("EvtxProgress: timeout - no progress events received in 30s");
        setTimedOut(true);
      }, 30000);
    };
    const unlisten = listen<ParseProgress>("parse-progress", (event) => {
      console.log("EvtxProgress: got event", event.payload);
      rearmGuard();
      setProgress(event.payload);

      // 完成判定:认后端显式 done 终态事件——无计数遍的世界里 total 恒 0,
      // 「total>0 && current>=total」的推断式判定永远不成立(2026-10-04 回归)。
      // 保留旧式判定兼容带 total 的事件。
      const p = event.payload;
      const completed = p.phase === "done" || (p.total > 0 && p.current >= p.total);
      if (completed && !hasNavigated.current) {
        hasNavigated.current = true;
        if (onDone) {
          onDone();
        } else {
          navigate(`/data?root=${encodeURIComponent(outputDir)}`);
        }
      }
    });

    rearmGuard(); // 初始 30s:覆盖监听已注册但尚无事件的窗口
    void unlisten.then((fn) => {
      onReadyRef.current?.(); // 握手:监听已生效,宿主现在可以安全触发解析
      return fn;
    });

    return () => {
      if (timer !== undefined) clearTimeout(timer);
      unlisten.then((fn) => fn());
    };
  }, [outputDir, navigate, onDone]);

  // Show error on timeout
  if (timedOut) {
    return (
      <div className="flex items-center justify-center h-full">
        <div className="mx-auto max-w-lg w-full p-6 rounded-xl bg-destructive/10 ring-1 ring-destructive/20">
          <p className="text-sm font-medium text-destructive mb-2">解析超时</p>
          <p className="text-xs text-destructive/80">30 秒内未收到进度事件。请检查 parse_debug.log 和后端是否正常。</p>
        </div>
      </div>
    );
  }

  // phase 两阶段展示:preparing(加载消息库)转圈,parsing 显示已处理条数
  // (性能优先:无计数遍,后端不产精确百分比,total=0 时走不定态进度条)。
  const phase = progress?.phase ?? "parsing";
  const hasTotal = (progress?.total ?? 0) > 0;
  const pct = progress ? Math.round(progress.percent * 10) / 10 : 0;

  return (
    <div className="flex items-center justify-center h-full">
      <div className="mx-auto max-w-md w-full text-center space-y-4">
        <Loader2 className="size-8 animate-spin mx-auto text-muted-foreground" />
        {phase === "preparing" && (
          <p className="text-sm text-muted-foreground">
            正在准备解析（加载消息库）...
          </p>
        )}
        {phase === "parsing" && (
          <p className="text-sm text-muted-foreground">
            {!progress
              ? "正在准备解析..."
              : hasTotal
                ? `正在解析 EVTX... ${progress.current} / ${progress.total} (${pct}%)`
                : `正在解析 EVTX... 已处理 ${progress.current.toLocaleString()} 条`}
          </p>
        )}
        {phase === "parsing" && progress && hasTotal && (
          <div className="w-full bg-secondary rounded-full h-2.5">
            <div
              className="bg-primary h-2.5 rounded-full transition-all duration-300"
              style={{ width: `${Math.min(pct, 100)}%` }}
            />
          </div>
        )}
        {phase === "parsing" && progress && !hasTotal && (
          <div className="w-full bg-secondary rounded-full h-2.5 overflow-hidden">
            <div className="bg-primary h-2.5 w-1/3 rounded-full animate-pulse" />
          </div>
        )}
      </div>
    </div>
  );
}
