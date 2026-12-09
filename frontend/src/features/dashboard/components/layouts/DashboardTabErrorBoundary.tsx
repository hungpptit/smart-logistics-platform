import React from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';

interface DashboardTabErrorBoundaryProps {
  tabLabel?: string;
  children: React.ReactNode;
}

interface DashboardTabErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
  retryCount: number;
}

/**
 * Per-tab React Error Boundary for DashboardShell.
 * Isolates runtime render errors to the active tab so the sidebar and other tabs stay usable.
 */
export class DashboardTabErrorBoundary extends React.Component<
  DashboardTabErrorBoundaryProps,
  DashboardTabErrorBoundaryState
> {
  public state: DashboardTabErrorBoundaryState = {
    hasError: false,
    errorMessage: '',
    retryCount: 0,
  };

  public static getDerivedStateFromError(error: Error): Partial<DashboardTabErrorBoundaryState> {
    return {
      hasError: true,
      errorMessage: error?.message || 'Đã xảy ra lỗi không xác định khi hiển thị dữ liệu.',
    };
  }

  public componentDidCatch(error: Error, errorInfo: React.ErrorInfo): void {
    console.error(
      `[DashboardTabErrorBoundary] Error rendering tab "${this.props.tabLabel || 'unknown'}":`,
      error,
      errorInfo.componentStack
    );
  }

  private handleRetry = (): void => {
    this.setState((prev) => ({
      hasError: false,
      errorMessage: '',
      retryCount: prev.retryCount + 1,
    }));
  };

  public render(): React.ReactNode {
    if (this.state.hasError) {
      return (
        <div
          role="alert"
          className="bg-white border border-red-200 rounded-xl p-8 shadow-sm flex flex-col items-center justify-center text-center max-w-lg mx-auto my-8"
        >
          <div className="w-12 h-12 rounded-full bg-red-50 text-[#bc0100] flex items-center justify-center mb-4">
            <AlertTriangle size={24} />
          </div>
          <h3 className="text-base font-extrabold text-slate-900 mb-1">
            Không tải được mục này
          </h3>
          {this.props.tabLabel && (
            <p className="text-xs font-semibold text-slate-500 mb-2">
              Mục: {this.props.tabLabel}
            </p>
          )}
          <p className="text-xs text-red-700 bg-red-50 border border-red-100 rounded-lg px-3 py-2 mb-5 max-w-full break-words font-mono">
            {this.state.errorMessage}
          </p>
          <button
            type="button"
            onClick={this.handleRetry}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#bc0100] hover:bg-red-700 text-white text-xs font-bold transition-colors cursor-pointer"
          >
            <RefreshCw size={14} />
            Thử lại
          </button>
        </div>
      );
    }

    return <React.Fragment key={this.state.retryCount}>{this.props.children}</React.Fragment>;
  }
}
