/**
 * CSV Table Renderer Plugin
 *
 * Demonstrates the new plugin system:
 * - Uses PluginAPI (api.loadFile / api.query) instead of direct invoke
 * - Uses @hotech/ui shared components
 */

import { useState, useEffect } from "react";
import { usePluginAPI } from "@hotech/ui/hooks/use-plugin-api";
import type { LoadResult, QueryResult, ProgressEvent } from "@hotech/ui/api/plugin-api";

// ── Types ──

export interface RendererProps {
  source: { path: string; label?: string };
  reportRoot: string;
}

// ── Component ──

export function CsvTableRenderer({ source, reportRoot }: RendererProps) {
  const api = usePluginAPI();
  const [loadResult, setLoadResult] = useState<LoadResult | null>(null);
  const [queryResult, setQueryResult] = useState<QueryResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<ProgressEvent | null>(null);

  // Load file on mount
  useEffect(() => {
    let cancelled = false;

    async function load() {
      try {
        setLoading(true);
        setError(null);

        // Subscribe to progress
        const unsubscribe = api.onProgress((event) => {
          if (!cancelled) setProgress(event);
        });

        // Load file via PluginAPI
        const result = await api.loadFile(source.path, reportRoot);

        if (!cancelled) {
          setLoadResult(result);
          setLoading(false);
        }

        unsubscribe();
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err));
          setLoading(false);
        }
      }
    }

    load();

    return () => {
      cancelled = true;
    };
  }, [source.path, reportRoot, api]);

  // Query data when loadResult changes
  useEffect(() => {
    if (!loadResult) return;
    let cancelled = false;

    async function query() {
      try {
        const result = await api.query(loadResult!.sessionId, {
          offset: 0,
          limit: 100,
        });
        if (!cancelled) setQueryResult(result);
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      }
    }

    query();
    return () => {
      cancelled = true;
    };
  }, [loadResult, api]);

  // ── Render ──

  if (loading) {
    return (
      <div className="flex items-center justify-center h-full">
        <div className="text-center">
          <div className="animate-spin w-6 h-6 border-2 border-primary border-t-transparent rounded-full mx-auto mb-2" />
          <p className="text-sm text-muted-foreground">
            {progress?.message || "加载中..."}
          </p>
          {progress && (
            <div className="w-48 h-1 bg-muted rounded-full mt-2 mx-auto">
              <div
                className="h-full bg-primary rounded-full transition-all"
                style={{ width: `${progress.percent}%` }}
              />
            </div>
          )}
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex items-center justify-center h-full text-destructive">
        <p>加载失败: {error}</p>
      </div>
    );
  }

  if (!queryResult) {
    return (
      <div className="flex items-center justify-center h-full text-muted-foreground">
        <p>无数据</p>
      </div>
    );
  }

  return (
    <div className="h-full flex flex-col">
      {/* Header */}
      <div className="shrink-0 border-b px-4 py-2">
        <h3 className="text-sm font-medium">{source.label || "CSV 表格"}</h3>
        <p className="text-xs text-muted-foreground">
          {loadResult?.totalRecords || 0} 行 · {queryResult.columns.length} 列
        </p>
      </div>

      {/* Table */}
      <div className="flex-1 overflow-auto">
        <table className="w-full text-sm">
          <thead className="sticky top-0 bg-background">
            <tr>
              {queryResult.columns.map((col) => (
                <th key={col.name} className="text-left px-3 py-2 border-b font-medium">
                  {col.label || col.name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {queryResult.rows.map((row, i) => (
              <tr key={i} className="hover:bg-muted/50">
                {row.map((cell, j) => (
                  <td key={j} className="px-3 py-1.5 border-b">
                    {cell != null ? String(cell) : ""}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
