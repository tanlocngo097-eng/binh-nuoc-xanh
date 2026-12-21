import { ArrowLeft } from 'lucide-react';

export type AppRoute = 'student' | 'admin';

interface HeaderProps {
  activeRoute: AppRoute;
  onNavigate: (route: AppRoute) => void;
}

export function Header({ activeRoute, onNavigate }: HeaderProps) {
  return (
    <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur-md">
      <div className="mx-auto max-w-6xl px-4 sm:px-6 h-14 flex items-center justify-between gap-4">
        <button
          type="button"
          onClick={() => onNavigate('student')}
          className="text-base sm:text-lg font-bold tracking-tight text-sky-900 hover:text-sky-600 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          Bình Nước Xanh
        </button>

        {activeRoute === 'admin' && (
          <button
            type="button"
            onClick={() => onNavigate('student')}
            className="min-h-[38px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm font-medium text-slate-600 hover:text-sky-700 hover:bg-sky-50 transition-colors whitespace-nowrap cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>Trang học sinh</span>
          </button>
        )}
      </div>
    </header>
  );
}
