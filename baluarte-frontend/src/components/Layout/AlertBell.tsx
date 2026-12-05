import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import type { AlertFiringList } from '@/types';
import { api } from '@/services/api';
import { BellIcon } from '@/components/icons';
import { formatRelative } from '@/lib/format';
import { cn } from '@/lib/cn';

/** De quanto em quanto tempo o sino consulta a API (também é o relógio da avaliação no servidor). */
export const ALERT_BELL_POLL_MS = 60_000;

/**
 * Sino de alertas (W04, US-013): os últimos disparos das regras do usuário, com o contador de não
 * lidos. Abrir o painel marca tudo como lido. Só aparece para Administrador e Analista (quem decide
 * é a API; o Topbar só não monta o sino para o Colaborador). Falha na consulta não mostra erro: o
 * sino fica como estava e tenta de novo no próximo ciclo.
 */
export function AlertBell() {
  const [data, setData] = useState<AlertFiringList | null>(null);
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const panelId = useId();

  const load = useCallback(async () => {
    try {
      setData(await api.listAlertFirings());
    } catch {
      // Sem barulho: o próximo ciclo tenta de novo.
    }
  }, []);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(), ALERT_BELL_POLL_MS);
    return () => window.clearInterval(timer);
  }, [load]);

  useEffect(() => {
    if (!open) return undefined;
    const onPointerDown = (event: MouseEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const unread = data?.unread ?? 0;

  const toggle = () => {
    const next = !open;
    setOpen(next);
    if (next && unread > 0) {
      // Mostra o que era novo nesta abertura e zera o contador.
      api
        .markAlertFiringsRead()
        .then(() => setData((prev) => (prev ? { ...prev, unread: 0 } : prev)))
        .catch(() => undefined);
    }
    if (!next && data) setData({ items: data.items.map((i) => ({ ...i, read: true })), unread: 0 });
  };

  const label = unread > 0 ? `Alertas: ${unread} não lido${unread > 1 ? 's' : ''}` : 'Alertas';

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={toggle}
        aria-label={label}
        aria-expanded={open}
        aria-controls={panelId}
        title={label}
        data-testid="alert-bell"
        className="relative rounded-md p-2 text-slate-600 hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink dark:text-slate-300 dark:hover:bg-slate-800 dark:focus-visible:ring-white"
      >
        <BellIcon size={18} />
        {unread > 0 && (
          <span
            aria-hidden="true"
            className="absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-red-600 px-1 text-[10px] font-semibold leading-none text-white"
          >
            {unread > 9 ? '9+' : unread}
          </span>
        )}
      </button>

      <div
        id={panelId}
        hidden={!open}
        role="region"
        aria-label="Alertas disparados"
        className="absolute right-0 top-full z-40 mt-1 w-[22rem] max-w-[calc(100vw-2rem)] rounded-lg border border-slate-200 bg-white shadow-lg dark:border-slate-700 dark:bg-slate-900"
      >
        <div className="border-b border-slate-200 px-4 py-2.5 text-sm font-semibold text-ink dark:border-slate-700 dark:text-white">
          Alertas disparados
        </div>
        {!data?.items.length ? (
          <p className="px-4 py-6 text-center text-sm text-slate-500 dark:text-slate-400">
            Nenhum alerta disparado.
          </p>
        ) : (
          <ul className="max-h-[60vh] overflow-y-auto py-1">
            {data.items.map((item) => (
              <li key={item.id}>
                <Link
                  to={item.link}
                  onClick={() => setOpen(false)}
                  className={cn(
                    'block px-4 py-2.5 hover:bg-slate-50 dark:hover:bg-slate-800',
                    !item.read && 'bg-sky-50/60 dark:bg-sky-950/30',
                  )}
                >
                  <span className="block text-sm font-medium text-ink dark:text-white">
                    Alerta disparado: {item.ruleName}. Clique para ver detalhes.
                  </span>
                  <span className="mt-0.5 block text-xs text-slate-600 dark:text-slate-300">
                    {item.title}
                  </span>
                  <span className="mt-0.5 block text-[11px] text-slate-500 dark:text-slate-400">
                    {formatRelative(item.createdAt)}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
        <div className="border-t border-slate-200 px-4 py-2 text-right dark:border-slate-700">
          <Link
            to="/alerts"
            onClick={() => setOpen(false)}
            className="text-xs font-medium text-ink underline dark:text-white"
          >
            Gerenciar alertas
          </Link>
        </div>
      </div>
    </div>
  );
}
