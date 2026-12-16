import React from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';

interface State {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<{ children: React.ReactNode }, State> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): State {
    let message = 'حدث خطأ غير متوقع أثناء تحميل البيانات.';
    try {
      const parsed = JSON.parse(error.message);
      if (parsed && parsed.operationType && parsed.path) {
        message = `صلاحيات غير كافية لتنفيذ (${parsed.operationType}) على المسار (${parsed.path}). تأكد من أن حسابك يمتلك صلاحية admin أو viewer في Firestore.`;
      }
    } catch {
      if (error.message) message = error.message;
    }
    return { hasError: true, message };
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-950 p-6" dir="rtl">
          <div className="max-w-md w-full rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
            <div className="flex items-center gap-3 text-rose-600 dark:text-rose-400">
              <AlertTriangle className="w-6 h-6 shrink-0" />
              <h1 className="text-lg font-bold">تعذر إتمام العملية</h1>
            </div>
            <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
              {this.state.message}
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-slate-900 dark:bg-sky-600 text-white text-sm font-medium hover:bg-slate-800 dark:hover:bg-sky-500 transition-colors"
            >
              <RotateCcw className="w-4 h-4" />
              إعادة تحميل اللوحة
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
