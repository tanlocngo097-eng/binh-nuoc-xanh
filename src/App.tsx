import { useEffect, useState } from 'react';
import { AlertCircle, Lock } from 'lucide-react';
import { AdminView } from './components/AdminView';
import { Header, type AppRoute } from './components/Header';
import { StudentView } from './components/StudentView';
import type { AppMode } from './types';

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

  useEffect(() => {
    const onHashChange = () => setRoute(readRouteFromHash());
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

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
    <div className="min-h-dvh flex flex-col bg-slate-50 text-slate-900">
      <Header activeRoute={route} onNavigate={navigate} />

      <main className="flex-1 w-full mx-auto max-w-6xl px-4 sm:px-6 py-6 sm:py-8 space-y-6">
        {route === 'student' && (
          <>
            {mode === 'demo' && (
              <div
                role="status"
                className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm font-medium text-amber-900 flex items-center gap-2.5"
              >
                <AlertCircle className="w-4 h-4 shrink-0 text-amber-700" />
                <span>Bản thử nghiệm (Sandbox) — không tính vào điểm thi đua chính thức</span>
              </div>
            )}

            <StudentView key={`student-${mode}`} mode={mode} />
          </>
        )}

        {route === 'admin' && <AdminView />}
      </main>

      <footer className="border-t border-slate-200 py-6 px-4 sm:px-6">
        <div className="mx-auto max-w-6xl space-y-4">
          <div className="flex flex-col sm:flex-row items-center justify-between gap-2 text-xs text-slate-500">
            <span>Bình Nước Xanh · Thi đua bảo vệ môi trường</span>
            <span>Xử lý AI ngay trên trình duyệt · Không lưu ảnh gốc</span>
          </div>

          {route === 'student' && (
            <div className="pt-4 border-t border-slate-200/70 flex flex-col items-center gap-3 text-xs">
              <button
                type="button"
                onClick={() => navigate('admin')}
                className="min-h-[36px] inline-flex items-center gap-1.5 px-3 rounded-lg text-slate-500 hover:text-sky-700 hover:bg-sky-50 transition-colors cursor-pointer"
              >
                <Lock className="w-3.5 h-3.5" />
                <span>Quản lý</span>
              </button>

              <div
                aria-label="Chọn chế độ tham gia"
                className="inline-flex items-center gap-1 p-1 rounded-lg bg-slate-200/70 border border-slate-200"
              >
                <button
                  type="button"
                  onClick={() => {
                    setMode('live');
                    window.scrollTo({ top: 0, behavior: 'smooth' });
                  }}
                  className={`min-h-[32px] px-3 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                    mode === 'live'
                      ? 'bg-white text-sky-700 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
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
                  className={`min-h-[32px] px-3 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                    mode === 'demo'
                      ? 'bg-white text-amber-800 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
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
