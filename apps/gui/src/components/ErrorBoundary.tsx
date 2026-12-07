// ── React ErrorBoundary ──
// 捕获渲染错误，防止白屏崩溃

import { Component, type ErrorInfo, type ReactNode } from "react";
import { AlertTriangle, RotateCcw } from "lucide-react";

interface ErrorBoundaryProps {
  children: ReactNode;
  /** 自定义后备 UI 的标题 */
  title?: string;
  /** 是否显示重试按钮 */
  showRetry?: boolean;
  /** fallback 渲染完全自定义 */
  fallback?: (error: Error, retry: () => void) => ReactNode;
}

interface ErrorBoundaryState {
  error: Error | null;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo): void {
    console.error("[ErrorBoundary] Caught an error:", error);
    console.error("[ErrorBoundary] Component stack:", errorInfo.componentStack);
  }

  handleRetry = () => {
    this.setState({ error: null });
  };

  render() {
    if (this.state.error) {
      if (this.props.fallback) {
        return this.props.fallback(this.state.error, this.handleRetry);
      }

      const title = this.props.title ?? "页面渲染出错";
      return (
        <div className="flex flex-col items-center justify-center h-full gap-4 p-8 text-center">
          <AlertTriangle className="h-12 w-12 text-destructive/80" />
          <div>
            <h2 className="text-lg font-semibold text-foreground">{title}</h2>
            <p className="text-sm text-muted-foreground mt-1 max-w-md">
              发生了意外错误，组件已回退到此安全状态。
            </p>
          </div>
          {this.props.showRetry !== false && (
            <button
              className="inline-flex items-center gap-2 rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90 transition-colors"
              onClick={this.handleRetry}
            >
              <RotateCcw className="h-4 w-4" />
              重试
            </button>
          )}
          <details className="text-left max-w-lg w-full">
            <summary className="text-xs text-muted-foreground cursor-pointer hover:text-foreground">
              错误详情
            </summary>
            <pre className="mt-2 text-xs text-destructive bg-destructive/5 rounded-md p-3 overflow-auto max-h-48 whitespace-pre-wrap break-all font-mono">
              {this.state.error.message}
              {"\n\n"}
              {this.state.error.stack}
            </pre>
          </details>
        </div>
      );
    }

    return this.props.children;
  }
}
