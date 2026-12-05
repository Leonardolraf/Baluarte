import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import type { Asset, ScanConfig, ScanReport } from '@/types';
import { api } from '@/services/api';
import { useAsync } from '@/hooks/useAsync';
import { errorMessage, isHttpError } from '@/lib/errors';
import { isScanInProgress, isScanRepeatable, SCAN_STATUS_CLASS, SCAN_STATUS_LABEL } from '@/lib/severity';
import { formatDateTime, formatNumber, formatRelative, formatTimeLeft } from '@/lib/format';
import {
  Button,
  Card,
  Checkbox,
  EmptyState,
  ErrorState,
  FormErrorBanner,
  FormField,
  LoadingSpinner,
  PageHeader,
  Select,
  StatusPill,
  TBody,
  Table,
  Td,
  Th,
  THead,
  Tr,
} from '@/components';
import { ActivityIcon, BugIcon, PlayIcon, RefreshIcon, XCircleIcon } from '@/components/icons';

/** Intervalo da consulta automática enquanto houver varredura em fila ou em andamento. */
export const SCAN_POLL_MS = 3_000;

/** Quantos avisos de "varredura concluída" ficam visíveis (os mais recentes primeiro). */
const MAX_COMPLETION_NOTICES = 3;

function findingsHref(host: string): string {
  return `/vulnerabilities?q=${encodeURIComponent(host)}`;
}

/**
 * Progresso da varredura em curso (B26): etapa, percentual e conclusão prevista, como o
 * servidor calculou na última consulta. Concluída mostra 100%; o resto, travessão.
 */
function ScanProgressCell({ scan }: { scan: ScanReport }) {
  // W01: a varredura real que falhou diz por quê (nunca parece "concluída sem achados").
  if (scan.status === 'failed') {
    return (
      <p className="max-w-xs text-xs text-red-700 dark:text-red-300" data-testid="scan-error">
        {scan.error || 'A varredura falhou; nada foi registrado.'}
      </p>
    );
  }
  if (!isScanInProgress(scan.status)) {
    return (
      <span className="tabular-nums text-slate-500 dark:text-slate-400">
        {scan.status === 'completed' ? '100%' : '—'}
      </span>
    );
  }
  const timeLeft = formatTimeLeft(scan.estimatedCompletionAt);
  return (
    <div className="min-w-[11rem] space-y-1.5">
      <div className="flex items-center justify-between gap-3 text-xs">
        <span className="text-ink dark:text-white">{scan.stage}</span>
        <span className="tabular-nums text-slate-500 dark:text-slate-400">{scan.progress}%</span>
      </div>
      <div
        role="progressbar"
        aria-label={`Progresso da varredura de ${scan.assetName}`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={scan.progress}
        aria-valuetext={`${scan.progress}%, ${scan.stage}`}
        className="h-1.5 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800"
      >
        <div
          className="h-full rounded-full bg-ink transition-[width] duration-500 motion-reduce:transition-none dark:bg-white"
          style={{ width: `${scan.progress}%` }}
        />
      </div>
      {timeLeft && scan.estimatedCompletionAt ? (
        <div className="text-xs text-slate-500 dark:text-slate-400">
          Conclusão prevista em{' '}
          <time dateTime={scan.estimatedCompletionAt} title={formatDateTime(scan.estimatedCompletionAt)}>
            {timeLeft}
          </time>
        </div>
      ) : null}
    </div>
  );
}

function duration(scan: ScanReport): string {
  if (scan.durationSec == null) return '—';
  return scan.durationSec < 60
    ? `${scan.durationSec} s`
    : `${Math.floor(scan.durationSec / 60)} min ${scan.durationSec % 60} s`;
}

/** O que a linha está fazendo agora (W09): só uma ação por vez na tela. */
type RowAction = { id: string; kind: 'cancel' | 'repeat' };

interface ScanRowsProps {
  items: ScanReport[];
  /** Ativos que não podem receber varredura agora (em curso ou inativos), com o motivo. */
  blockedAssets: Map<string, string>;
  pending: RowAction | null;
  onCancel: (scan: ScanReport) => void;
  onRepeat: (scan: ScanReport) => void;
}

function ScanRows({ items, blockedAssets, pending, onCancel, onRepeat }: ScanRowsProps) {
  return (
    <TBody>
      {items.map((scan) => (
        <Tr key={scan.id}>
          <Td>
            <div className="font-medium text-ink dark:text-white">{scan.assetName}</div>
            <div className="font-mono text-xs text-slate-500 dark:text-slate-400">{scan.assetHost}</div>
          </Td>
          <Td>
            <StatusPill label={SCAN_STATUS_LABEL[scan.status]} colorClass={SCAN_STATUS_CLASS[scan.status]} />
            <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              {scan.mode === 'real' ? 'Real · OWASP ZAP + Nuclei' : 'Simulada'}
            </div>
          </Td>
          <Td>
            <ScanProgressCell scan={scan} />
          </Td>
          <Td className="whitespace-nowrap text-slate-500 dark:text-slate-400">
            <time dateTime={scan.startedAt} title={formatDateTime(scan.startedAt)}>
              {formatRelative(scan.startedAt)}
            </time>
          </Td>
          <Td className="tabular-nums text-slate-500 dark:text-slate-400">{duration(scan)}</Td>
          <Td align="right">
            {/* Os achados só existem quando a varredura conclui. */}
            {scan.status !== 'completed' ? (
              <span className="text-slate-500 dark:text-slate-400">—</span>
            ) : scan.findingsCount > 0 && scan.assetHost ? (
              <Link
                to={findingsHref(scan.assetHost)}
                className="inline-flex items-center gap-1 font-semibold tabular-nums text-ink underline-offset-4 hover:underline dark:text-white"
              >
                {formatNumber(scan.findingsCount)}
                <BugIcon size={14} />
              </Link>
            ) : (
              <span className="tabular-nums">{formatNumber(scan.findingsCount)}</span>
            )}
          </Td>
          <Td align="right">
            {isScanInProgress(scan.status) ? (
              <Button
                size="sm"
                variant="outline"
                leftIcon={<XCircleIcon size={14} />}
                loading={pending?.id === scan.id && pending.kind === 'cancel'}
                disabled={pending !== null}
                aria-label={`Cancelar a varredura de ${scan.assetName}`}
                onClick={() => onCancel(scan)}
              >
                Cancelar
              </Button>
            ) : isScanRepeatable(scan.status) ? (
              <Button
                size="sm"
                variant="ghost"
                leftIcon={<RefreshIcon size={14} />}
                loading={pending?.id === scan.id && pending.kind === 'repeat'}
                disabled={pending !== null || blockedAssets.has(scan.assetId)}
                title={blockedAssets.get(scan.assetId)}
                aria-label={`Repetir a varredura de ${scan.assetName}`}
                onClick={() => onRepeat(scan)}
              >
                Repetir
              </Button>
            ) : null}
          </Td>
        </Tr>
      ))}
    </TBody>
  );
}

/**
 * Varreduras OWASP (simuladas no servidor, ou reais com ZAP + Nuclei nos alvos autorizados, W01): iniciar uma varredura por ativo e acompanhar
 * o status (Em fila → Em andamento → Concluída) e o progresso (B26). A varredura em curso pode
 * ser cancelada e a encerrada (concluída ou cancelada) pode ser repetida no mesmo ativo (W09). Enquanto houver
 * varredura em curso, cada uma delas é consultada de novo (`GET /scans/:id`) a cada
 * {@link SCAN_POLL_MS} ms, sem piscar a tela; ao concluir, um aviso leva aos achados.
 */
export default function ScanListPage() {
  const scansState = useAsync<ScanReport[]>(() => api.listScans(), []);
  const assetsState = useAsync<Asset[]>(() => api.listAssets(), []);
  // W01: sem resposta do servidor, o modo real fica escondido (seguro por omissão).
  const configState = useAsync<ScanConfig>(() => api.getScanConfig(), []);
  const realConfig = configState.data?.realMode ? configState.data : null;
  const { data, error, loading, reload, setData } = scansState;

  const [assetId, setAssetId] = useState('');
  const [realScan, setRealScan] = useState(false);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);

  const [completed, setCompleted] = useState<ScanReport[]>([]);

  // W09: cancelar/repetir. Uma ação por vez; o resultado fica num aviso acima da tabela.
  const [pending, setPending] = useState<RowAction | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const scans = data ?? [];
  const running = scans.filter((scan) => isScanInProgress(scan.status));
  const inProgress = running.length > 0;
  const busyAssets = new Set(running.map((s) => s.assetId));
  const activeAssets = (assetsState.data ?? []).filter((asset) => asset.status === 'active');
  // Repetir só faz sentido se o ativo pode receber varredura agora; o servidor confere de novo.
  const blockedAssets = new Map<string, string>();
  for (const asset of assetsState.data ?? [])
    if (asset.status !== 'active') blockedAssets.set(asset.id, 'Ativo inativo: não recebe varredura');
  for (const id of busyAssets) blockedAssets.set(id, 'Já existe uma varredura em andamento para este ativo');
  const selectedAsset = activeAssets.find((asset) => asset.id === assetId);
  const realAllowed =
    !!realConfig && !!selectedAsset && realConfig.authorizedHosts.includes(selectedAsset.host.toLowerCase());

  // Consulta silenciosa (sem o estado de carregamento) só das varreduras que ainda vão
  // mudar: uma requisição leve por varredura em curso, em vez da lista inteira.
  const runningKey = running.map((s) => s.id).join(',');
  const polling = useRef(false);
  useEffect(() => {
    if (!runningKey) return undefined;
    const ids = runningKey.split(',');
    const timer = window.setInterval(() => {
      if (polling.current) return;
      polling.current = true;
      void Promise.allSettled(ids.map((id) => api.getScan(id)))
        .then((results) => {
          // Falha pontual de uma consulta: a varredura fica como estava e a próxima rodada tenta de novo.
          const fresh = new Map<string, ScanReport>();
          for (const result of results) {
            if (result.status === 'fulfilled') fresh.set(result.value.id, result.value);
          }
          if (fresh.size === 0) return;
          const finished = [...fresh.values()].filter(
            (scan) => scan.status === 'completed' || scan.status === 'failed',
          );
          if (finished.length > 0) {
            setCompleted((previous) =>
              [...finished, ...previous.filter((p) => !fresh.has(p.id))].slice(0, MAX_COMPLETION_NOTICES),
            );
          }
          setData((previous) => previous?.map((scan) => fresh.get(scan.id) ?? scan) ?? previous);
        })
        .finally(() => {
          polling.current = false;
        });
    }, SCAN_POLL_MS);
    return () => window.clearInterval(timer);
  }, [runningKey, setData]);

  /** Recusa do servidor por conflito (409: o estado mudou enquanto a tela estava aberta): lê a lista de novo. */
  async function refreshAfterConflict(err: unknown) {
    if (!isHttpError(err) || err.status !== 409) return;
    try {
      setData(await api.listScans());
    } catch {
      // A mensagem do erro original já está na tela; o botão Atualizar tenta de novo.
    }
  }

  async function onCancel(scan: ScanReport) {
    if (
      !window.confirm(
        `Cancelar a varredura de ${scan.assetName} (${scan.assetHost})? Nenhum achado será gerado.`,
      )
    )
      return;
    setPending({ id: scan.id, kind: 'cancel' });
    setActionNotice(null);
    setActionError(null);
    try {
      const cancelled = await api.cancelScan(scan.id);
      setData(
        (previous) => previous?.map((item) => (item.id === cancelled.id ? cancelled : item)) ?? previous,
      );
      setActionNotice(
        `Varredura de ${scan.assetName} cancelada. O ativo já pode receber uma nova varredura.`,
      );
    } catch (err) {
      setActionError(errorMessage(err, 'Não foi possível cancelar a varredura.'));
      await refreshAfterConflict(err);
    } finally {
      setPending(null);
    }
  }

  async function onRepeat(scan: ScanReport) {
    setPending({ id: scan.id, kind: 'repeat' });
    setActionNotice(null);
    setActionError(null);
    try {
      await api.repeatScan(scan.id);
      setData(await api.listScans());
      setActionNotice(`Nova varredura de ${scan.assetName} enfileirada.`);
    } catch (err) {
      setActionError(errorMessage(err, 'Não foi possível repetir a varredura.'));
      await refreshAfterConflict(err);
    } finally {
      setPending(null);
    }
  }

  async function onStart(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!assetId) {
      setStartError('Selecione o ativo a ser varrido.');
      return;
    }
    setStarting(true);
    setStartError(null);
    try {
      await api.startScan(assetId, realScan && realAllowed ? 'real' : 'simulated');
      setAssetId('');
      setRealScan(false);
      setData(await api.listScans());
    } catch (err) {
      setStartError(errorMessage(err));
    } finally {
      setStarting(false);
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Varreduras"
        description={
          realConfig
            ? 'Varreduras OWASP Top 10 por ativo: simulada por padrão ou real (OWASP ZAP + Nuclei) nos alvos que o servidor autoriza.'
            : 'Varreduras OWASP Top 10 por ativo. A execução é simulada no servidor.'
        }
        actions={
          <Button
            variant="outline"
            leftIcon={<RefreshIcon size={16} />}
            loading={loading}
            onClick={() => void reload()}
          >
            Atualizar
          </Button>
        }
      />

      <form noValidate onSubmit={(event) => void onStart(event)} aria-busy={starting || undefined}>
        <Card
          title="Nova varredura"
          subtitle="Um ativo só recebe uma nova varredura quando a anterior terminar ou for cancelada."
        >
          <div className="space-y-4">
            <FormErrorBanner message={startError} />
            <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
              <FormField label="Ativo" htmlFor="scan-asset" className="sm:w-96">
                <Select
                  id="scan-asset"
                  value={assetId}
                  onChange={(event) => setAssetId(event.target.value)}
                  disabled={starting || !assetsState.data}
                >
                  <option value="">{assetsState.data ? 'Selecione o ativo' : 'Carregando ativos…'}</option>
                  {activeAssets.map((asset) => (
                    <option key={asset.id} value={asset.id} disabled={busyAssets.has(asset.id)}>
                      {asset.name} ({asset.host}){busyAssets.has(asset.id) ? ' · em andamento' : ''}
                    </option>
                  ))}
                </Select>
              </FormField>
              <Button type="submit" leftIcon={<PlayIcon size={16} />} loading={starting}>
                Iniciar varredura
              </Button>
            </div>
            {realConfig ? (
              <Checkbox
                id="scan-real"
                checked={realScan && realAllowed}
                disabled={!realAllowed || starting}
                onChange={(event) => setRealScan(event.target.checked)}
                label="Varredura real (OWASP ZAP + Nuclei)"
                description={
                  selectedAsset && !realAllowed
                    ? `O host ${selectedAsset.host} não está entre os alvos autorizados pelo servidor: só a simulada.`
                    : `Envia requisições de verdade ao ativo. Só alvos autorizados pelo servidor: ${realConfig.authorizedHosts.join(', ')}.`
                }
              />
            ) : null}
          </div>
        </Card>
      </form>

      {error && !data ? (
        <ErrorState
          status={error.status}
          message={error.message}
          onRetry={() => void reload()}
          retrying={loading}
        />
      ) : !data ? (
        <LoadingSpinner label="Carregando varreduras…" />
      ) : scans.length === 0 ? (
        <EmptyState
          icon={<ActivityIcon size={28} />}
          title="Nenhuma varredura ainda"
          description="Escolha um ativo acima para iniciar a primeira varredura."
        />
      ) : (
        <Card title="Histórico" subtitle="Mais recentes primeiro" flush>
          <p className="px-5 pt-3 text-xs text-slate-500 dark:text-slate-400" aria-live="polite">
            {inProgress
              ? 'Atualizando automaticamente enquanto houver varredura em andamento. A varredura continua mesmo se você sair desta tela.'
              : ''}
          </p>
          {actionError ? <FormErrorBanner message={actionError} className="mx-5 mt-3" /> : null}
          <p
            role="status"
            className="px-5 text-sm text-ink empty:hidden dark:text-white"
            data-testid="scan-action-notice"
          >
            {actionNotice ?? ''}
          </p>
          <div role="status" className="px-5" data-testid="scan-completed-notices">
            {completed.length > 0 ? (
              <ul className="mt-3 space-y-2">
                {completed.map((scan) => (
                  <li
                    key={scan.id}
                    className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-md bg-slate-50 px-3 py-2 text-sm text-ink ring-1 ring-inset ring-slate-200 dark:bg-slate-800/60 dark:text-white dark:ring-slate-700"
                  >
                    <span>
                      Varredura de <strong className="font-semibold">{scan.assetName}</strong>{' '}
                      {scan.status === 'failed'
                        ? `falhou: ${scan.error || 'nada foi registrado.'}`
                        : 'concluída: '}
                      {scan.status === 'failed'
                        ? null
                        : scan.findingsCount === 0
                          ? 'nenhum achado.'
                          : `${formatNumber(scan.findingsCount)} ${scan.findingsCount === 1 ? 'achado' : 'achados'}.`}
                    </span>
                    {scan.findingsCount > 0 && scan.assetHost ? (
                      <Link
                        to={findingsHref(scan.assetHost)}
                        className="inline-flex items-center gap-1 font-semibold underline underline-offset-4"
                      >
                        Ver achados
                        <BugIcon size={14} />
                      </Link>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
          <div className="overflow-x-auto">
            <Table>
              <THead>
                <tr>
                  <Th>Ativo</Th>
                  <Th>Status</Th>
                  <Th>Progresso</Th>
                  <Th>Iniciada</Th>
                  <Th>Duração</Th>
                  <Th align="right">Achados</Th>
                  <Th align="right">Ações</Th>
                </tr>
              </THead>
              <ScanRows
                items={scans}
                blockedAssets={blockedAssets}
                pending={pending}
                onCancel={(scan) => void onCancel(scan)}
                onRepeat={(scan) => void onRepeat(scan)}
              />
            </Table>
          </div>
        </Card>
      )}
    </div>
  );
}
