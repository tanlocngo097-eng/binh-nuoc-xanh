import { useEffect, useState } from 'react';
import { AlertCircle, Lock } from 'lucide-react';
import { AdminView } from './components/AdminView';
import { Header, type AppRoute } from './components/Header';
import { StudentView } from './components/StudentView';
import type { AppMode } from './types';

const THEME_STORAGE_KEY = 'eco-bottle-theme';
const MODE_STORAGE_KEY = 'eco-bottle-web-mode';

function readRouteFromHash(): AppRoute {
  const hash = window.location.hash.replace(/^#\/?/, '').toLowerCase();
  if (hash === 'admin' || hash.startsWith('admin/')) return 'admin';
  return 'student';
}

function readInitialMode(): AppMode {
  try {
    const saved = localStorage.getItem(MODE_STORAGE_KEY);
    if (saved === 'demo' || saved === 'live') return saved;
  } catch {
    // Ignore storage failures
  }
  return 'live';
}

export default function App() {
  const [route, setRoute] = useState<AppRoute>(() => readRouteFromHash());
  const [mode, setMode] = useState<AppMode>(() => readInitialMode());
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    if (typeof document !== 'undefined' && document.documentElement.classList.contains('dark')) {
      return 'dark';
    }
    return 'light';
  });

  useEffect(() => {
    const onHashChange = () => setRoute(readRouteFromHash());
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    try {
      localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // Ignore storage failures
    }
  }, [theme]);

  useEffect(() => {
    try {
      localStorage.setItem(MODE_STORAGE_KEY, mode);
    } catch {
      // Ignore storage failures
    }
  }, [mode]);

  const navigate = (next: AppRoute) => {
    setRoute(next);
    window.location.hash = next === 'student' ? '#/' : `#/${next}`;
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  return (
    <div className="min-h-dvh flex flex-col bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 transition-colors">
      <Header
        activeRoute={route}
        onNavigate={navigate}
        theme={theme}
        onToggleTheme={() => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))}
      />

      <main className="flex-1 w-full mx-auto max-w-6xl px-4 sm:px-6 py-6 sm:py-8 space-y-6">
        {route === 'student' && (
          <>
            {/* Notice banner when Test mode is active */}
            {mode === 'demo' && (
              <div
                role="status"
                className="rounded-xl border border-amber-300 dark:border-amber-800/70 bg-amber-50 dark:bg-amber-950/40 px-4 py-3 text-sm font-medium text-amber-950 dark:text-amber-200 flex items-center gap-2.5"
              >
                <AlertCircle className="w-4 h-4 shrink-0 text-amber-700 dark:text-amber-400" />
                <span>Bản thử nghiệm — không tính điểm chính thức</span>
              </div>
            )}

            <StudentView key={`student-${mode}`} mode={mode} />
          </>
        )}

        {route === 'admin' && <AdminView />}
      </main>

      <footer className="border-t border-slate-200 dark:border-slate-800 py-6 px-4 sm:px-6">
        <div className="mx-auto max-w-6xl space-y-4">
          <div className="flex flex-col sm:flex-row items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
            <span>Bình Nước Xanh · Thi đua bảo vệ môi trường</span>
            <span>Ảnh được phân tích ngay trên máy và không lưu ảnh gốc lên hệ thống</span>
          </div>

          {route === 'student' && (
            <div className="pt-4 border-t border-slate-200/70 dark:border-slate-800/70 flex flex-col items-center gap-3 text-xs">
              <button
                type="button"
                onClick={() => navigate('admin')}
                className="min-h-[36px] inline-flex items-center gap-1.5 px-3 rounded-lg text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-200/60 dark:hover:bg-slate-800/60 transition-colors cursor-pointer"
              >
                <Lock className="w-3.5 h-3.5" />
                <span>Quản lý</span>
              </button>

              <div
                aria-label="Chọn chế độ tham gia"
                className="inline-flex items-center gap-1 p-1 rounded-lg bg-slate-200/60 dark:bg-slate-900 border border-slate-200 dark:border-slate-800"
              >
                <button
                  type="button"
                  onClick={() => {
                    setMode('live');
                    window.scrollTo({ top: 0, behavior: 'smooth' });
                  }}
                  className={`min-h-[32px] px-3 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                    mode === 'live'
                      ? 'bg-white dark:bg-slate-800 text-emerald-700 dark:text-emerald-400 shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}
                >
                  Bản chính thức
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMode('demo');
                    window.scrollTo({ top: 0, behavior: 'smooth' });
                  }}
                  className={`min-h-[32px] px-3 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                    mode === 'demo'
                      ? 'bg-white dark:bg-slate-800 text-amber-800 dark:text-amber-400 shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}
                >
                  Bản thử nghiệm
                </button>
              </div>
            </div>
          )}
        </div>
      </footer>
    </div>
  );
}
