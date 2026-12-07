// ── Shared UI primitives: Spinner, ErrorBanner, EmptyTip ──
// Eliminates duplicated loading/error/empty state JSX across renderers.

import type { ReactNode } from "react";

// ── Spinner ──

export interface SpinnerProps {
  /** Size variant. Default: "md" */
  size?: "sm" | "md" | "lg";
  /** Optional text label below the spinner */
  text?: string;
  /** Extra class names */
  className?: string;
}

const SPINNER_SIZES = {
  sm: "w-3 h-3 border-2",
  md: "w-6 h-6 border-2",
  lg: "w-8 h-8 border-4",
} as const;

export function Spinner({ size = "md", text, className = "" }: SpinnerProps) {
  return (
    <div className={`flex items-center justify-center gap-2 ${className}`} role="status">
      <div className={`${SPINNER_SIZES[size]} border-primary border-t-transparent rounded-full animate-spin`} />
      {text && <span className="text-sm text-muted-foreground">{text}</span>}
    </div>
  );
}

// ── ErrorBanner ──

export interface ErrorBannerProps {
  /** Error message to display */
  error: string;
  /** Optional retry callback */
  onRetry?: () => void;
  /** Extra class names */
  className?: string;
}

export function ErrorBanner({ error, onRetry, className = "" }: ErrorBannerProps) {
  return (
    <div className={`flex items-center justify-center h-full text-destructive ${className}`}>
      <div className="flex flex-col items-center gap-2">
        <span>Error: {error}</span>
        {onRetry && (
          <button
            className="text-xs underline text-muted-foreground hover:text-foreground"
            onClick={onRetry}
          >
            重试
          </button>
        )}
      </div>
    </div>
  );
}

// ── EmptyTip ──

export interface EmptyTipProps {
  /** Message to display. Default: "无数据" */
  text?: string;
  /** Optional icon or extra content */
  children?: ReactNode;
  /** Extra class names */
  className?: string;
}

export function EmptyTip({ text = "无数据", children, className = "" }: EmptyTipProps) {
  return (
    <div className={`flex items-center justify-center h-full text-muted-foreground ${className}`}>
      <div className="flex flex-col items-center gap-2">
        {children}
        <span>{text}</span>
      </div>
    </div>
  );
}

// ── Loading state (spinner + text, inline) ──

export interface LoadingStateProps {
  text?: string;
  className?: string;
}

export function LoadingState({ text = "加载中...", className = "" }: LoadingStateProps) {
  return (
    <div className={`flex items-center justify-center h-full ${className}`} role="status">
      <div className="flex flex-col items-center gap-2">
        <Spinner size="md" />
        <span className="text-sm text-muted-foreground">{text}</span>
      </div>
    </div>
  );
}
