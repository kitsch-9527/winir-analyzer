import { useEffect, useState, useRef } from "react";
import type { ReportSource } from "~/lib/report";
import type { TextMeta } from "~/lib/generated/TextMeta";
import type { TextMatch } from "~/lib/generated/TextMatch";
import { loadTextOperator, getTextMeta, loadTextLines, searchText, cancelSearch } from "~/pipelines/text";
import { useVirtualizer } from "@tanstack/react-virtual";
import Highlighter from "react-highlight-words";
import { Input } from "~/components/ui/input";
import { Button } from "~/components/ui/button";
import { Badge } from "~/components/ui/badge";
import { Skeleton } from "~/components/ui/skeleton";
import { EncodingPopover } from "~/components/EncodingPopover";
import { Search, ChevronUp, ChevronDown, X, WrapText } from "lucide-react";
import { formatBytes } from "../_shared";

export interface TextViewRendererProps {
  source: ReportSource;
  reportRoot: string;
}

// ── Component ──

export function TextViewRenderer({
  source,
  reportRoot,
}: TextViewRendererProps) {
  // ── File meta state ──
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [meta, setMeta] = useState<TextMeta | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // ── Line cache ──
  // Only caches lines within current viewport ± overscan range.
  // tick forces re-render after cache is populated.
  const linesRef = useRef<Map<number, string>>(new Map());
  const [, setTick] = useState(0);

  // ── Search state ──
  const [searchTerm, setSearchTerm] = useState("");
  const [searchTrigger, setSearchTrigger] = useState(0);
  const [matches, setMatches] = useState<TextMatch[]>([]);
  const [currentMatchIdx, setCurrentMatchIdx] = useState(-1);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);

  // ── Encoding override ──
  const [activeEncoding, setActiveEncoding] = useState<string | null>(null);

  // ── Word wrap ──
  const [wordWrap, setWordWrap] = useState(false);
  const wordWrapRef = useRef(wordWrap);
  wordWrapRef.current = wordWrap;

  // Measure actual monospace character width at runtime
  // (varies by font, browser, OS — can't hardcode)
  const charWidthRef = useRef(8);
  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const probe = document.createElement("span");
    probe.textContent = "X".repeat(50);
    probe.style.cssText = "font:inherit;position:absolute;visibility:hidden;white-space:nowrap";
    el.appendChild(probe);
    charWidthRef.current = probe.getBoundingClientRect().width / 50;
    el.removeChild(probe);
  }, []);

  // Re-measure all virtual items when word wrap toggles
  useEffect(() => {
    virtualizer.measure();
    // 豁免：**有意只按 wordWrap 键控**（见上注释）——virtualizer 实例每渲染更新身份，
    // 并入依赖会变成每渲染重测量。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wordWrap]);

  // ── Virtual scroll container ref ──
  const scrollContainerRef = useRef<HTMLDivElement>(null);

  // ── Virtualizer ──
  const totalLines = meta ? Number(meta.total_lines) : 0;
  const lineNumChars = Math.max(4, Math.ceil(Math.log10(Math.max(1, totalLines + 1))) + 1);
  const virtualizer = useVirtualizer({
    count: totalLines,
    estimateSize: (index) => {
      if (!wordWrapRef.current) return 22;
      const line = linesRef.current.get(index);
      if (!line) return 22;
      // Compute chars per visual line using runtime-measured char width
      const cw = scrollContainerRef.current?.clientWidth ?? 800;
      const contentWidth = Math.max(200, cw - 62);
      const cwPerChar = charWidthRef.current;
      const charsPerVisualLine = Math.floor(contentWidth / cwPerChar);
      if (charsPerVisualLine <= 0) return 22;
      const visualLines = Math.max(1, Math.ceil(line.length / charsPerVisualLine));
      return visualLines * 22;
    },
    overscan: 30,
    getScrollElement: () => scrollContainerRef.current,
  });
  const virtualItems = virtualizer.getVirtualItems();

  // ── Load meta on mount ──
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    // Clear stale line cache when switching files
    linesRef.current.clear();

    // source.encoding：采集端在 report.json 里如实声明的字节编码（EPI v2 §4.2），
    // 消费端 MUST 尊重 MUST NOT 猜测（GBK 日志 / UTF-16 是现场常态）。
    loadTextOperator(reportRoot, source.path, source.encoding)
      .then(async ({ sessionId: sid }) => {
        if (cancelled) return;
        setSessionId(sid);
        const result = await getTextMeta(sid);
        if (!cancelled) {
          setMeta(result);
          setLoading(false);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(
            err instanceof Error ? err.message : "Failed to load text meta",
          );
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [reportRoot, source.path, source.encoding]);

  // ── Load lines for visible range ──
  useEffect(() => {
    if (virtualItems.length === 0) return;

    const toLoad: { offset: number; limit: number }[] = [];
    let batchStart = -1;
    let batchEnd = -1;

    for (const item of virtualItems) {
      const idx = item.index;
      if (!linesRef.current.has(idx)) {
        if (batchStart === -1) {
          batchStart = idx;
          batchEnd = idx + 1;
        } else {
          batchEnd = idx + 1;
        }
      } else if (batchStart !== -1) {
        toLoad.push({ offset: batchStart, limit: batchEnd - batchStart });
        batchStart = -1;
      }
    }
    if (batchStart !== -1) {
      toLoad.push({ offset: batchStart, limit: batchEnd - batchStart });
    }

    if (toLoad.length === 0) return;

    Promise.all(
      toLoad.map(({ offset, limit }) =>
        loadTextLines(sessionId!, offset, limit)
          .then((res) => {
            res.lines.forEach((line, i) => {
              linesRef.current.set(offset + i, line);
            });
            setTick((t) => t + 1);
          })
          .catch((err: unknown) => {
            const msg =
              err instanceof Error ? err.message : "Failed to load lines";
            for (let i = offset; i < offset + limit; i++) {
              if (!linesRef.current.has(i)) {
                linesRef.current.set(i, `[Load failed: ${msg}]`);
              }
            }
            setTick((t) => t + 1);
          }),
      ),
    );
    // We depend on the virtual items array — each scroll may produce a
    // new set of visible indices that need to be fetched passed to the
    // batch-loading logic above.
    // 豁免：**有意只按 virtualItems 键控**（滚动驱动的懒加载，见上注释）。
    // sessionId 经闭包取最新值（effect 每渲染重建）；并入依赖只会在切换文件时
    // 多跑一次批量拉取，与加载 effect（按 sessionId 键控）重复。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [virtualItems]);

  // ── Ref to capture latest searchTerm for the trigger effect ──
  const searchTermRef = useRef(searchTerm);
  searchTermRef.current = searchTerm;

  // ── Execute search on trigger (button click or Enter key) ──
  // Does NOT auto-search on typing — user must explicitly trigger.
  useEffect(() => {
    if (searchTrigger === 0) return;
    const term = searchTermRef.current;
    if (!term) {
      setMatches([]);
      setCurrentMatchIdx(-1);
      setSearchError(null);
      setSearchLoading(false);
      return;
    }

    let cancelled = false;

    setSearchLoading(true);
    setSearchError(null);

    (async () => {
      try {
        const result = await searchText(
          sessionId!,
          term,
          false,
        );
        if (cancelled) return;
        setMatches(result.matches);
        setCurrentMatchIdx(result.matches.length > 0 ? 0 : -1);
      } catch (err: unknown) {
        if (cancelled) return;
        setSearchError(err instanceof Error ? err.message : "搜索失败");
        setMatches([]);
        setCurrentMatchIdx(-1);
      } finally {
        if (!cancelled) {
          setSearchLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
    // 豁免：**有意不含 sessionId**——搜索只在显式触发（searchTrigger 递增）或参数
    // （报告/源/编码）变化时执行；sessionId 并入会在切换文件时用陈旧 trigger 重发搜索。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchTrigger, reportRoot, source.path, activeEncoding]);

  // ── Navigation helpers ──

  function goToMatch(dir: 1 | -1) {
    if (matches.length === 0) return;
    const next =
      (currentMatchIdx + dir + matches.length) % matches.length;
    setCurrentMatchIdx(next);
    virtualizer.scrollToIndex(Number(matches[next].line), {
      align: "center",
    });
  }

  function clearSearch() {
    setSearchTerm("");
    setMatches([]);
    setCurrentMatchIdx(-1);
    setSearchError(null);
  }

  // ── Render: Loading ──

  if (loading) {
    return (
      <div className="flex flex-col h-full p-4 space-y-2">
        {Array.from({ length: 8 }).map((_, i) => (
          <Skeleton key={i} className="h-[22px] w-full" />
        ))}
      </div>
    );
  }

  // ── Render: Error ──

  if (error) {
    return (
      <div className="p-6 text-sm text-gray-600">
        <table className="border-separate border-spacing-x-4 border-spacing-y-1.5">
          <tbody>
            <tr>
              <td className="text-gray-400 font-medium">Path</td>
              <td className="font-mono text-gray-800">
                {source.path || "(no file)"}
              </td>
            </tr>
            <tr>
              <td className="text-gray-400 font-medium">Label</td>
              <td>{source.label}</td>
            </tr>
            {source.summary && (
              <tr>
                <td className="text-gray-400 font-medium">Summary</td>
                <td>{source.summary}</td>
              </tr>
            )}
            <tr>
              <td className="text-gray-400 font-medium">Render</td>
              <td className="font-mono">{source.render}</td>
            </tr>
            <tr>
              <td className="text-gray-400 font-medium">Error</td>
              <td className="text-red-500">{error}</td>
            </tr>
          </tbody>
        </table>
      </div>
    );
  }

  // ── Render: Empty ──

  if (!meta || totalLines === 0) {
    return (
      <div className="p-4 text-sm text-gray-400" role="status">
        No content
      </div>
    );
  }

  // ── Render: Main ──

  return (
    <div className="flex flex-col h-full">
      {/* Header — Search bar */}
      <header className="sticky top-0 z-10 bg-background border-b px-3 py-2 flex items-center gap-2">
        <div className="relative flex-1 max-w-sm">
          <Search className="absolute left-2 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input
            type="search"
            placeholder="搜索... (Ctrl+F)"
            className="pl-8 pr-20 h-8"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && searchTerm) {
                setSearchTrigger((n) => n + 1);
              }
            }}
          />
          <div className="absolute right-1 top-1/2 -translate-y-1/2 flex items-center gap-0.5">
            {searchTerm && (
              <Button
                variant="ghost"
                size="icon"
                aria-label="Clear search"
                onClick={clearSearch}
                className="h-6 w-6"
              >
                <X className="h-3 w-3" />
              </Button>
            )}
            <Button
              variant="ghost"
              size="icon"
              aria-label="Search"
              className="h-6 w-6 text-muted-foreground hover:text-foreground"
              onClick={() => {
                if (searchTerm) setSearchTrigger((n) => n + 1);
              }}
              disabled={!searchTerm}
            >
              <Search className="h-3.5 w-3.5" />
            </Button>
          </div>
        </div>


        {searchLoading && (
          <Button
            variant="ghost"
            size="icon"
            aria-label="Cancel search"
            className="h-6 w-6 shrink-0"
            onClick={() => { if (sessionId) cancelSearch(sessionId); }}
            title="取消搜索"
          >
            <X className="h-3 w-3" />
          </Button>
        )}

        {matches.length > 0 && (
          <div className="flex items-center gap-1 shrink-0">
            <Badge variant="outline" className="text-xs font-mono">
              {currentMatchIdx + 1}/{matches.length}
            </Badge>
            <Button
              variant="ghost"
              size="icon"
              aria-label="Previous match"
              className="h-7 w-7"
              onClick={() => goToMatch(-1)}
            >
              <ChevronUp className="h-4 w-4" />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              aria-label="Next match"
              className="h-7 w-7"
              onClick={() => goToMatch(1)}
            >
              <ChevronDown className="h-4 w-4" />
            </Button>
          </div>
        )}

        {searchError && (
          <span className="text-xs text-red-500 shrink-0">
            {searchError}
          </span>
        )}
      </header>

      {/* Main — Virtual scroll area */}
      <main
        ref={scrollContainerRef}
        className={"flex-1 font-mono text-sm overflow-y-auto" + (wordWrap ? " overflow-x-hidden" : "")}
      >
        <div
          className="relative w-full"
          style={{ height: virtualizer.getTotalSize() }}
        >
          {virtualItems.map((item) => {
            const line = linesRef.current.get(item.index);
            return (
              <div
                key={item.key}
                data-index={item.index}
                ref={virtualizer.measureElement}
                className={"flex absolute left-0 w-full" + (wordWrap ? " even:bg-muted/20" : "")}
                style={{
                  top: item.start,
                  minHeight: item.size,
                }}
              >
                <span
                  className="text-right tabular-nums select-none text-muted-foreground shrink-0 pr-2 border-r border-border mr-2 leading-[22px]"
                  style={{ width: `${lineNumChars}ch` }}
                >
                  {item.index + 1}
                </span>
                <span className={"flex-1 min-w-0 leading-[22px]" + (wordWrap ? " whitespace-pre-wrap break-words" : " whitespace-nowrap")}>
                  {line ? (
                    searchTerm ? (
                      <Highlighter
                        searchWords={[searchTerm]}
                        textToHighlight={line}
                        highlightClassName="bg-yellow-200/80 dark:bg-yellow-600/30 rounded-sm"
                        activeClassName="bg-orange-300/90 dark:bg-orange-500/40 rounded-sm ring-1 ring-orange-400"
                        autoEscape
                        caseSensitive={false}
                      />
                    ) : (
                      line
                    )
                  ) : (
                    " "
                  )}
                </span>
              </div>
            );
          })}
        </div>
      </main>

      {/* Footer — Status bar */}
      <footer className="sticky bottom-0 bg-background border-t px-3 py-1.5 text-xs text-muted-foreground flex items-center gap-1">
        <span>共 {meta.estimated_lines ? "≈" : ""}{totalLines.toLocaleString()} 行</span>
        <span className="text-border mx-0.5">|</span>
        <EncodingPopover
          currentEncoding={meta.encoding}
          confidence={meta.encoding_confidence}
          onEncodingChange={(enc) => {
            setActiveEncoding(enc);
            linesRef.current.clear();
            setTick((t) => t + 1);
            // Reload with new encoding（幂等键含编码 → 真的按新编码重解，不拿回旧会话）
            loadTextOperator(reportRoot, source.path, enc)
              .then(async ({ sessionId: sid }) => {
                setSessionId(sid);
                const result = await getTextMeta(sid);
                setMeta(result);
              })
              .catch((err: unknown) => {
                setError(
                  err instanceof Error ? err.message : "加载失败",
                );
              });
          }}
        />
        <span className="text-border mx-0.5">|</span>
        <span>文件大小 {formatBytes(Number(meta.total_bytes))}</span>
        <div className="flex-1" />
        <Button
          variant="ghost"
          size="sm"
          aria-label={wordWrap ? "关闭自动换行" : "开启自动换行"}
          className={"h-5 px-1 text-xs gap-0.5 " + (wordWrap ? "text-foreground" : "text-muted-foreground hover:text-foreground")}
          onClick={() => setWordWrap((w) => !w)}
          title={wordWrap ? "关闭自动换行" : "开启自动换行"}
        >
          <WrapText className="h-3.5 w-3.5" />
          <span>{wordWrap ? "换行" : "不换行"}</span>
        </Button>
      </footer>
    </div>
  );
}
