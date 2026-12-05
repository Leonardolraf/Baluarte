import { Link, Outlet } from 'react-router-dom';
import { BaluarteMark } from '@/components/Brand/BaluarteMark';

/**
 * Casca da área pública de videoaulas (#12): própria, sem o menu nem o topo do painel. A área
 * não oferece nenhum caminho para as telas internas; o único link de saída é a página inicial.
 */
export default function AulasLayout() {
  return (
    <div className="flex min-h-screen flex-col bg-slate-50 dark:bg-ink">
      <header className="border-b border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
        <div className="mx-auto flex max-w-5xl items-center justify-between px-4 py-3">
          <Link to="/aulas" className="flex items-center gap-2 text-ink dark:text-white">
            <BaluarteMark size={28} />
            <span className="display text-lg">Baluarte Aulas</span>
          </Link>
          <Link
            to="/"
            className="text-sm text-slate-500 underline-offset-4 hover:underline dark:text-slate-400"
          >
            Página inicial
          </Link>
        </div>
      </header>
      <main id="conteudo" className="mx-auto flex w-full max-w-5xl flex-1 flex-col px-4 py-8">
        <Outlet />
      </main>
    </div>
  );
}
