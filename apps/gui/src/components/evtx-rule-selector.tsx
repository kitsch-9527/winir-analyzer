import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, FileSpreadsheet, FolderOpen, Loader2, MessagesSquare } from "lucide-react";

import { Button } from "~/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "~/components/ui/card";
import { pickFile } from "~/lib/dialog";
import { getLastRulesDir, setLastRulesDir } from "~/lib/evtx-rules-dir";
import type { RuleInfo } from "~/pipelines/evtx-analysis";
import { listRules, scanEvtxChannels } from "~/pipelines/evtx-analysis";

// ── Types ──

export interface EvtxRuleSelectorProps {
  evtxPath: string;
  onStartAnalysis: (selectedRules: string[], msgDbPath: string, withXml: boolean) => void;
}

type LoadingPhase = "idle" | "loading" | "ready" | "error";

// ── Helpers ──

async function pickMsgDb(): Promise<string | null> {
  try {
    return await pickFile({ filters: [{ name: "Messages Database", extensions: ["db"] }] });
  } catch {
    return null;
  }
}

async function pickDirectory(): Promise<string | null> {
  try {
    return await pickFile({ directory: true });
  } catch {
    return null;
  }
}

// ── Component ──

export function EvtxRuleSelector({ evtxPath, onStartAnalysis }: EvtxRuleSelectorProps) {
  // 初始目录取会话记忆(空 = 尚未选过):不再预填 EVTX 所在目录——
  // 那里通常没有 yaml,只会得到空列表加一场白跑的通道扫描(2026-10-04 拍板)。
  const [currentRulesDir, setCurrentRulesDir] = useState(getLastRulesDir());
  const [phase, setPhase] = useState<LoadingPhase>(currentRulesDir ? "loading" : "idle");
  const [evtxChannels, setEvtxChannels] = useState<string[]>([]);
  const [allRules, setAllRules] = useState<RuleInfo[]>([]);
  const [selectedRules, setSelectedRules] = useState<Set<string>>(new Set());
  const [msgDbPath, setMsgDbPath] = useState<string | null>(null);
  const [withXml, setWithXml] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const loadingRef = useRef(false);
  // 通道扫描代次:切换规则目录后,旧扫描的迟到结果不得覆盖新状态
  const scanGenRef = useRef(0);

  // 规则列表(毫秒级)立即渲染;通道扫描后台限流执行——全量解析大 EVTX
  // 可达分钟级,阻塞规则列表曾让选择器像卡死(2026-10-03 用户反馈)。
  const loadData = useCallback(async (dir: string) => {
    if (loadingRef.current) return;
    loadingRef.current = true;
    setPhase("loading");
    const scanGen = ++scanGenRef.current;
    try {
      const rules = await listRules(dir);
      setAllRules(rules);
      setPhase("ready");

      void scanEvtxChannels(evtxPath, 1000)
        .then((channels) => {
          if (scanGen !== scanGenRef.current) return; // 过期扫描,丢弃
          setEvtxChannels(channels);
          const channelSet = new Set(channels.map((c) => c.toLowerCase()));
          const matchingNames = new Set<string>();
          for (const rule of rules) {
            if (rule.channels.some((ch) => channelSet.has(ch.toLowerCase()))) {
              matchingNames.add(rule.name);
            }
          }
          // 增量预勾选:不清掉用户已手动勾选的规则
          if (matchingNames.size > 0) {
            setSelectedRules((prev) => new Set([...prev, ...matchingNames]));
          }
        })
        .catch(() => {
          // 通道扫描失败只影响预勾选与徽章,规则选择不受影响
        });
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
      setPhase("error");
    } finally {
      loadingRef.current = false;
    }
  }, [evtxPath]);

  // Load on mount — 目录为空(idle)时不加载:规则与通道扫描都等目录选定后才开始
  useEffect(() => {
    if (!currentRulesDir) return;
    loadData(currentRulesDir);
  }, [currentRulesDir, loadData]);

  // Pick rules directory — 写回会话记忆,下一个 EVTX 沿用
  const handlePickRulesDir = useCallback(async () => {
    const dir = await pickDirectory();
    if (dir) {
      setLastRulesDir(dir);
      setCurrentRulesDir(dir);
    }
  }, []);

  // 跳过规则目录:rule-free 解析合法(f28afcdb),目录留空停在 ready 态,
  // 之后仍可在底部随时补选(补选会触发加载)
  const handleSkip = useCallback(() => setPhase("ready"), []);

  // Select messages.db
  const handlePickMsgDb = useCallback(async () => {
    const path = await pickMsgDb();
    if (path) setMsgDbPath(path);
  }, []);

  // Toggle rule selection
  const toggleRule = useCallback((ruleName: string) => {
    setSelectedRules((prev) => {
      const next = new Set(prev);
      if (next.has(ruleName)) next.delete(ruleName);
      else next.add(ruleName);
      return next;
    });
  }, []);

  // Start analysis — pass rules file paths, messages db and the raw-XML switch
  const handleStart = useCallback(() => {
    if (!msgDbPath) return;
    // Map selected rule names to their file paths (empty if none selected)
    const selectedPaths = allRules
      .filter((r) => selectedRules.has(r.name))
      .map((r) => r.file_path);
    onStartAnalysis(selectedPaths, msgDbPath, withXml);
  }, [selectedRules, allRules, msgDbPath, withXml, onStartAnalysis]);

  // Sort rules: matching EVTX channels first
  const channelSet = useMemo(
    () => new Set(evtxChannels.map((c) => c.toLowerCase())),
    [evtxChannels],
  );

  const sortedRules = useMemo(() => {
    return [...allRules].sort((a, b) => {
      const aMatches = a.channels.some((ch: string) => channelSet.has(ch.toLowerCase())) ? 0 : 1;
      const bMatches = b.channels.some((ch: string) => channelSet.has(ch.toLowerCase())) ? 0 : 1;
      return aMatches - bMatches;
    });
  }, [allRules, channelSet]);

  const canStart = msgDbPath !== null;

  // ── Idle state（尚未选择规则目录）──

  if (phase === "idle") {
    return (
      <div className="flex items-center justify-center h-full">
        <Card className="mx-auto max-w-md w-full text-center" size="sm">
          <CardContent className="pt-6">
            <FolderOpen className="size-8 mx-auto mb-4 text-muted-foreground" />
            <p className="text-sm font-medium mb-1">请选择规则目录</p>
            <p className="text-xs text-muted-foreground mb-4">
              规则是存放在独立目录的 YAML 文件；选定后自动列出规则并按通道预勾选
            </p>
            <div className="flex flex-col items-center gap-2">
              <Button size="sm" type="button" onClick={handlePickRulesDir}>
                <FolderOpen className="size-4 mr-1" />
                选择规则目录
              </Button>
              <Button
                variant="ghost"
                size="sm"
                type="button"
                className="text-muted-foreground"
                onClick={handleSkip}
              >
                跳过，不使用规则解析
              </Button>
            </div>
          </CardContent>
        </Card>
      </div>
    );
  }

  // ── Loading state ──

  if (phase === "loading") {
    return (
      <div className="flex items-center justify-center h-full">
        <Card className="mx-auto max-w-md w-full text-center" size="sm">
          <CardContent className="pt-6">
            <Loader2 className="size-8 animate-spin mx-auto mb-4 text-muted-foreground" />
            <p className="text-sm text-muted-foreground">正在加载规则...</p>
          </CardContent>
        </Card>
      </div>
    );
  }

  // ── Error state ──

  if (phase === "error") {
    return (
      <div className="flex items-center justify-center h-full">
        <Card className="mx-auto max-w-md w-full" size="sm">
          <CardHeader>
            <CardTitle className="text-destructive">加载失败</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-sm text-muted-foreground">{errorMsg ?? "未知错误"}</p>
            {/* 记住的目录可能已被删/移动——错误态必须留重选出路,不能死胡同 */}
            <Button variant="outline" size="sm" type="button" className="mt-3" onClick={handlePickRulesDir}>
              <FolderOpen className="size-4 mr-1" />
              重新选择规则目录
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  // ── Ready state ──

  const evtxFileLabel = evtxPath.split(/[/\\]/).pop() ?? evtxPath;

  return (
    <div className="flex items-start justify-center h-full pt-12">
      <Card className="mx-auto max-w-xl w-full" size="sm">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <FileSpreadsheet className="size-5" />
            EVTX 规则选择
          </CardTitle>
          <CardDescription className="truncate">
            文件: <span className="font-mono text-xs">{evtxFileLabel}</span>
            {evtxChannels.length > 0 && (
              <span className="ml-2 text-muted-foreground">
                (发现 {evtxChannels.length} 个通道: {evtxChannels.join(", ")})
              </span>
            )}
          </CardDescription>
        </CardHeader>

        <CardContent className="space-y-1 max-h-80 overflow-y-auto">
          {sortedRules.length === 0 && (
            currentRulesDir ? (
              <p className="text-sm text-muted-foreground py-4 text-center">
                未找到规则文件（{currentRulesDir} 下无 .yaml 文件）
              </p>
            ) : (
              <p className="text-sm text-muted-foreground py-4 text-center">
                未选择规则目录——将不使用规则解析，仅通用事件浏览
              </p>
            )
          )}
          {sortedRules.map((rule) => {
            const matchesChannels = rule.channels.some((ch: string) =>
              channelSet.has(ch.toLowerCase()),
            );
            return (
              <label
                key={rule.file_path}
                className={`flex items-start gap-3 px-3 py-2 rounded-md cursor-pointer transition-colors hover:bg-accent ${
                  matchesChannels ? "bg-accent/50 ring-1 ring-primary/20" : ""
                }`}
              >
                <input
                  type="checkbox"
                  checked={selectedRules.has(rule.name)}
                  onChange={() => toggleRule(rule.name)}
                  className="mt-0.5 size-4 accent-primary rounded"
                />
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-medium">{rule.name}</span>
                    {matchesChannels && (
                      <span className="text-xs text-primary inline-flex items-center gap-0.5">
                        <Check className="size-3" />
                        匹配通道
                      </span>
                    )}
                  </div>
                  <div className="text-xs text-muted-foreground mt-0.5 space-x-2">
                    <span>表: {rule.table}</span>
                    <span>事件ID: {rule.event_ids.join(", ")}</span>
                  </div>
                </div>
              </label>
            );
          })}
        </CardContent>

        <CardFooter className="flex flex-col gap-3 border-t pt-4">
          <div className="flex items-center gap-2 w-full">
            <Button
              variant="outline"
              size="sm"
              type="button"
              onClick={handlePickRulesDir}
            >
              <FolderOpen className="size-4 mr-1" />
              {currentRulesDir ? "切换规则目录" : "选择规则目录"}
            </Button>
            <span className="text-xs text-muted-foreground truncate">
              {currentRulesDir}
            </span>
          </div>
          <div className="flex items-center justify-between w-full">
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                type="button"
                onClick={handlePickMsgDb}
              >
                <MessagesSquare className="size-4 mr-1" />
                {msgDbPath ? "已选择 messages.db" : "选择 messages.db"}
              </Button>
              {msgDbPath && (
                <span className="text-xs text-muted-foreground truncate max-w-40">
                  {msgDbPath.split(/[/\\]/).pop()}
                </span>
              )}
            </div>
            <Button
              type="button"
              disabled={!canStart}
              onClick={handleStart}
            >
              开始解析{selectedRules.size > 0 ? ` (${selectedRules.size} 规则)` : ""}
            </Button>
          </div>
          <label className="flex items-center gap-2 text-xs text-muted-foreground cursor-pointer select-none">
            <input
              type="checkbox"
              checked={withXml}
              onChange={(e) => setWithXml(e.target.checked)}
              className="size-3.5 accent-primary rounded"
            />
            保留原始 XML（raw_xml，详情页可看；需二次解析，耗时约翻倍）
          </label>
        </CardFooter>
      </Card>
    </div>
  );
}
