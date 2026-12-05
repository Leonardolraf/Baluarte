import { useMemo, useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';
import type {
  StationDetail,
  StationPort,
  StationSoftware,
  StationThreat,
  StationVerification,
} from '@/types';
import { api } from '@/services/api';
import { useAuth } from '@/contexts/AuthContext';
import { useAsync } from '@/hooks/useAsync';
import { errorMessage } from '@/lib/errors';
import { ROUTE_ROLES } from '@/lib/roles';
import { AlertTriangleIcon, BugIcon, ShieldIcon } from '@/components/icons';
import { usePagination } from '@/hooks/usePagination';
import { formatDateTime, formatNumber, formatRelative } from '@/lib/format';
import {
  formatWindow,
  listenScope,
  SOFTWARE_SOURCE_LABEL,
  STATION_STATUS_CLASS,
  STATION_STATUS_DOT,
  STATION_STATUS_LABEL,
  THREAT_DETECTION_LABEL,
} from '@/lib/stations';
import {
  Button,
  Card,
  EmptyState,
  ErrorState,
  FormErrorBanner,
  FormField,
  Input,
  KeyValueList,
  LoadingSpinner,
  PageHeader,
  Pagination,
  StatusPill,
  TBody,
  Table,
  TableEmptyRow,
  Td,
  Th,
  THead,
  Tabs,
  Tr,
} from '@/components';

const EMPTY = '—';
const SOFTWARE_PAGE_SIZE = 25;

function Mono({ children }: { children: ReactNode }) {
  return <span className="break-all font-mono text-xs">{children}</span>;
}

function NoInventory() {
  return (
    <p className="text-sm text-slate-500 dark:text-slate-400">
      O agente ainda não enviou o inventário. Ele chega na próxima coleta.
    </p>
  );
}

function SoftwareTab({ items, collected }: { items: StationSoftware[]; collected: boolean }) {
  const [query, setQuery] = useState('');
  const filtered = useMemo(() => {
    const term = query.trim().toLowerCase();
    if (!term) return items;
    return items.filter(
      (item) => item.name.toLowerCase().includes(term) || (item.vendor ?? '').toLowerCase().includes(term),
    );
  }, [items, query]);
  const { page, pageSize, total, pageItems, setPage, setPageSize } = usePagination(
    filtered,
    SOFTWARE_PAGE_SIZE,
  );

  if (!collected && items.length === 0) return <NoInventory />;

  return (
    <div className="space-y-4">
      <FormField label="Filtrar programas" htmlFor="software-filter" className="sm:w-80">
        <Input
          id="software-filter"
          type="search"
          value={query}
          placeholder="Nome ou fornecedor"
          onChange={(event) => setQuery(event.target.value)}
        />
      </FormField>
      <div className="-mx-5 overflow-x-auto">
        <Table>
          <THead>
            <tr>
              <Th>Programa</Th>
              <Th>Versão</Th>
              <Th>Fornecedor</Th>
              <Th>Origem</Th>
            </tr>
          </THead>
          <TBody>
            {pageItems.length === 0 ? (
              <TableEmptyRow colSpan={4}>
                {items.length === 0 ? 'Nenhum programa no inventário.' : 'Nenhum programa com esse filtro.'}
              </TableEmptyRow>
            ) : (
              pageItems.map((item) => (
                <Tr key={`${item.source}|${item.name}|${item.version}`} data-testid="software-row">
                  <Td className="font-medium text-ink dark:text-white">{item.name}</Td>
                  <Td mono>{item.version || EMPTY}</Td>
                  <Td>{item.vendor ?? EMPTY}</Td>
                  <Td className="whitespace-nowrap text-slate-500 dark:text-slate-400">
                    {SOFTWARE_SOURCE_LABEL[item.source]}
                  </Td>
                </Tr>
              ))
            )}
          </TBody>
        </Table>
      </div>
      {total > SOFTWARE_PAGE_SIZE && (
        <Pagination
          className="-mx-5 -mb-5"
          page={page}
          pageSize={pageSize}
          total={total}
          onPageChange={setPage}
          onPageSizeChange={setPageSize}
          pageSizeOptions={[25, 50, 100]}
        />
      )}
    </div>
  );
}

const SCOPE_LABEL: Record<ReturnType<typeof listenScope>, string> = {
  all: 'Todas as interfaces',
  local: 'Só local',
  specific: 'Interface específica',
};

function PortsTab({ items, collected }: { items: StationPort[]; collected: boolean }) {
  if (!collected && items.length === 0) return <NoInventory />;
  return (
    <div className="-mx-5 overflow-x-auto">
      <Table>
        <THead>
          <tr>
            <Th align="right">Porta</Th>
            <Th>Protocolo</Th>
            <Th>Endereço</Th>
            <Th>Processo</Th>
          </tr>
        </THead>
        <TBody>
          {items.length === 0 ? (
            <TableEmptyRow colSpan={4}>Nenhuma porta em escuta.</TableEmptyRow>
          ) : (
            items.map((item) => (
              <Tr key={`${item.port}/${item.protocol}/${item.address}`} data-testid="port-row">
                <Td align="right" className="font-mono font-semibold tabular-nums text-ink dark:text-white">
                  {item.port}
                </Td>
                <Td>{item.protocol}</Td>
                <Td>
                  <div className="font-mono text-xs">{item.address}</div>
                  <div className="text-xs text-slate-500 dark:text-slate-400">
                    {SCOPE_LABEL[listenScope(item.address)]}
                  </div>
                </Td>
                <Td mono>{item.process ?? EMPTY}</Td>
              </Tr>
            ))
          )}
        </TBody>
      </Table>
    </div>
  );
}

/**
 * W02: arquivos maliciosos que o agente achou nas pastas de risco (Downloads e temporários). A
 * que não aparece mais na última coleta fica listada como "não encontrada": o arquivo pode ter
 * sido apagado, movido para fora das pastas ou a coleta pode ter falhado (remoção não confirmada).
 */
function ThreatsTab({ items }: { items: StationThreat[] | null }) {
  if (items === null) {
    return (
      <p className="text-sm text-slate-500 dark:text-slate-400">
        O servidor não informou a procura de arquivos maliciosos desta estação.
      </p>
    );
  }
  return (
    <div className="space-y-3">
      <p className="text-sm text-slate-600 dark:text-slate-300">
        O agente verifica só as pastas de downloads e de arquivos temporários. O conteúdo dos arquivos não sai
        da estação: chegam o caminho, o SHA-256 e a regra que casou.
      </p>
      <div className="overflow-x-auto">
        <Table>
          <THead>
            <tr>
              <Th>Arquivo</Th>
              <Th>Detecção</Th>
              <Th>Situação</Th>
              <Th>Detectado em</Th>
            </tr>
          </THead>
          <TBody>
            {items.length === 0 ? (
              <TableEmptyRow colSpan={4}>
                Nenhum arquivo malicioso encontrado nas pastas de risco.
              </TableEmptyRow>
            ) : (
              items.map((item) => (
                <Tr key={item.id} data-testid="threat-row">
                  <Td>
                    <div className="break-all font-mono text-xs text-ink dark:text-white">{item.path}</div>
                    <div className="break-all font-mono text-[11px] text-slate-500 dark:text-slate-400">
                      {item.sha256 ? `SHA-256 ${item.sha256}` : 'SHA-256 não informado'}
                    </div>
                  </Td>
                  <Td>
                    <div>{THREAT_DETECTION_LABEL[item.detection]}</div>
                    {item.detection !== 'hash' && (
                      <div className="font-mono text-xs text-slate-500 dark:text-slate-400">{item.rules}</div>
                    )}
                  </Td>
                  <Td>
                    {item.active ? (
                      <span className="font-semibold text-red-700 dark:text-red-300">
                        Presente na última coleta
                      </span>
                    ) : (
                      <span className="text-slate-600 dark:text-slate-300">
                        Não encontrado na última coleta
                        {item.removedAt && (
                          <span className="block text-xs text-slate-500 dark:text-slate-400">
                            desde {formatDateTime(item.removedAt)} (remoção não confirmada)
                          </span>
                        )}
                      </span>
                    )}
                  </Td>
                  <Td className="whitespace-nowrap">
                    {formatDateTime(item.detectedAt)}
                    <span className="block text-xs text-slate-500 dark:text-slate-400">
                      visto por último {formatRelative(item.lastSeenAt)}
                    </span>
                  </Td>
                </Tr>
              ))
            )}
          </TBody>
        </Table>
      </div>
    </div>
  );
}

function plural(n: number, singular: string, pluralForm: string): string {
  return `${formatNumber(n)} ${n === 1 ? singular : pluralForm}`;
}

/** Resultado da verificação de vulnerabilidades (B14), anunciado para leitores de tela. */
function VerificationResult({ result }: { result: StationVerification }) {
  const parts = [
    `${plural(result.newFindings, 'achado novo', 'achados novos')}`,
    `${plural(result.existingFindings, 'já registrado', 'já registrados')}`,
  ];
  // DT23: versão fora da faixa é verificado; programa fora do inventário não confirma a remoção.
  const semMotivo = result.resolvedFindings - result.resolvedByVersion - result.resolvedMissing;
  if (result.resolvedByVersion > 0) {
    parts.push(
      `${plural(result.resolvedByVersion, 'resolvido (versão instalada fora da faixa)', 'resolvidos (versão instalada fora da faixa)')}`,
    );
  }
  if (result.resolvedMissing > 0) {
    parts.push(
      `${plural(result.resolvedMissing, 'resolvido (programa não consta mais no inventário)', 'resolvidos (programa não consta mais no inventário)')}`,
    );
  }
  if (semMotivo > 0) parts.push(`${plural(semMotivo, 'resolvido', 'resolvidos')}`);
  return (
    <div
      role="status"
      data-testid="verification-result"
      className="rounded-lg bg-slate-50 px-4 py-3 text-sm text-slate-700 ring-1 ring-inset ring-slate-200 dark:bg-slate-800/60 dark:text-slate-200 dark:ring-slate-700"
    >
      {result.complete ? (
        <p className="font-medium text-ink dark:text-white">Verificação concluída: {parts.join(', ')}.</p>
      ) : (
        <p className="font-medium text-amber-700 dark:text-amber-300">
          Verificação incompleta: nada foi registrado. O que já foi consultado fica guardado e a próxima
          verificação continua de onde esta parou.
        </p>
      )}
      <p className="mt-1 text-slate-600 dark:text-slate-300">
        {plural(result.checkedPrograms, 'programa consultado', 'programas consultados')}
        {result.uncoveredPrograms > 0 &&
          ` · ${plural(result.uncoveredPrograms, 'sem cobertura nas bases', 'sem cobertura nas bases')}`}
        {result.noCvss > 0 &&
          ` · ${plural(result.noCvss, 'CVE sem nota CVSS', 'CVEs sem nota CVSS')} (não vira achado)`}
        {result.noFix > 0 &&
          ` · ${plural(result.noFix, 'CVE sem correção publicada', 'CVEs sem correção publicada')} (não vira achado)`}
      </p>
      {result.failures.length > 0 && (
        <p className="mt-1 font-medium text-amber-700 dark:text-amber-300">
          Sem resposta de {result.failures.join(' e ')}.
        </p>
      )}
      {result.pending > 0 && (
        <p className="mt-1 text-slate-600 dark:text-slate-300">
          {plural(result.pending, 'consulta ficou', 'consultas ficaram')} para a próxima verificação (limite
          por verificação).
        </p>
      )}
    </div>
  );
}

/**
 * Detalhe da estação (B13): resumo, programas instalados e portas abertas do último inventário.
 * B14: botão "Verificar vulnerabilidades" (Administrador/Analista), última verificação e achados.
 */
export default function StationDetailPage() {
  const { id = '' } = useParams<{ id: string }>();
  const { hasRole } = useAuth();
  const { data: station, error, loading, reload } = useAsync<StationDetail>(() => api.getStation(id), [id]);
  const [verifying, setVerifying] = useState(false);
  const [verification, setVerification] = useState<StationVerification | null>(null);
  const [verifyError, setVerifyError] = useState<string | null>(null);
  const canVerify = hasRole(...ROUTE_ROLES.stations);

  async function onVerify() {
    setVerifying(true);
    setVerifyError(null);
    setVerification(null);
    try {
      setVerification(await api.verifyStation(id));
      await reload();
    } catch (err) {
      setVerifyError(errorMessage(err));
    } finally {
      setVerifying(false);
    }
  }

  if (!station) {
    if (error) {
      if (error.status === 404) {
        return (
          <EmptyState
            tone="error"
            title="Estação não encontrada"
            description="A estação solicitada não existe ou o endereço está incorreto."
            action={{ label: 'Voltar para estações', to: '/stations' }}
            className="min-h-[50vh]"
          />
        );
      }
      // Em 403 o ErrorState já traz "Acesso negado" + "Voltar ao dashboard"; não sobrescrever.
      const forbidden = error.status === 403;
      return (
        <ErrorState
          status={error.status}
          title={forbidden ? undefined : 'Não foi possível carregar a estação'}
          message={forbidden ? undefined : error.message || 'Tente novamente em instantes.'}
          onRetry={() => void reload()}
          retrying={loading}
          className="min-h-[50vh]"
        />
      );
    }
    return <LoadingSpinner label="Carregando estação…" />;
  }

  const collected = !!station.inventoryAt;
  const summaryItems = [
    { label: 'Host', value: <Mono>{station.host}</Mono> },
    { label: 'Sistema operacional', value: station.os },
    { label: 'Plataforma', value: station.osPlatform ? <Mono>{station.osPlatform}</Mono> : EMPTY },
    { label: 'Build', value: station.osBuild ? <Mono>{station.osBuild}</Mono> : EMPTY },
    {
      label: 'Último contato',
      value: (
        <span className="flex flex-col">
          <span>{formatDateTime(station.lastSeenAt)}</span>
          {station.offlineAfterSec > 0 && (
            <span className="text-xs text-slate-500 dark:text-slate-400">
              Fica offline após {formatWindow(station.offlineAfterSec)} sem contato
            </span>
          )}
        </span>
      ),
    },
    {
      label: 'Último inventário',
      value: collected ? formatDateTime(station.inventoryAt) : 'Aguardando a primeira coleta',
    },
    {
      label: 'Última verificação de vulnerabilidades',
      value: station.verifiedAt ? formatDateTime(station.verifiedAt) : 'Nunca verificada',
    },
    {
      label: 'Achados em aberto',
      value:
        station.findingsOpen > 0 ? (
          // A lista de vulnerabilidades filtra por texto livre: o host leva aos achados da estação.
          <Link
            to={`/vulnerabilities?q=${encodeURIComponent(station.host)}`}
            className="inline-flex items-center gap-1 font-semibold tabular-nums text-ink underline-offset-4 hover:underline dark:text-white"
          >
            {formatNumber(station.findingsOpen)} de {formatNumber(station.findingsTotal)}
            <BugIcon size={14} />
          </Link>
        ) : (
          <span className="tabular-nums">
            0{station.findingsTotal > 0 ? ` de ${formatNumber(station.findingsTotal)}` : ''}
          </span>
        ),
    },
    {
      label: 'Arquivos maliciosos',
      value:
        station.activeThreats === null ? (
          <span className="text-slate-500 dark:text-slate-400">Não informado</span>
        ) : (
          <span
            className={`tabular-nums ${station.activeThreats > 0 ? 'font-semibold text-red-700 dark:text-red-300' : ''}`}
          >
            {formatNumber(station.activeThreats)} presente{station.activeThreats === 1 ? '' : 's'}
            {station.threatsTotal
              ? ` de ${formatNumber(station.threatsTotal)} detectado${station.threatsTotal === 1 ? '' : 's'}`
              : ''}
          </span>
        ),
    },
    { label: 'Inscrita em', value: formatDateTime(station.enrolledAt) },
    { label: 'Identificador do agente', value: <Mono>{station.identifier}</Mono> },
  ];

  const tabs = [
    {
      id: 'software',
      label: 'Programas instalados',
      count: station.software.length,
      content: <SoftwareTab items={station.software} collected={collected} />,
    },
    {
      id: 'ports',
      label: 'Portas abertas',
      count: station.ports.length,
      content: <PortsTab items={station.ports} collected={collected} />,
    },
    {
      id: 'threats',
      label: 'Arquivos maliciosos',
      count: station.activeThreats ?? undefined,
      content: <ThreatsTab items={station.threats} />,
    },
  ];
  const activeThreats = station.activeThreats ?? 0;

  return (
    <div className="space-y-6">
      <PageHeader
        breadcrumbs={[{ label: 'Estações', to: '/stations' }, { label: station.name }]}
        title={station.name}
        description={station.os}
        actions={
          canVerify ? (
            <Button
              leftIcon={<ShieldIcon size={16} />}
              loading={verifying}
              disabled={!collected}
              title={collected ? undefined : 'O inventário ainda não chegou'}
              onClick={() => void onVerify()}
            >
              Verificar vulnerabilidades
            </Button>
          ) : undefined
        }
        meta={
          <>
            <StatusPill
              label={STATION_STATUS_LABEL[station.status]}
              colorClass={STATION_STATUS_CLASS[station.status]}
              dotClass={STATION_STATUS_DOT[station.status]}
              size="md"
            />
            <span className="text-sm text-slate-600 dark:text-slate-300">
              Último contato{' '}
              <time dateTime={station.lastSeenAt} title={formatDateTime(station.lastSeenAt)}>
                {formatRelative(station.lastSeenAt)}
              </time>
            </span>
            <span className="text-sm text-slate-600 dark:text-slate-300">
              {formatNumber(station.softwareCount)} programas · {formatNumber(station.portCount)} portas
            </span>
          </>
        }
      />

      {activeThreats > 0 && (
        <div
          role="alert"
          data-testid="threat-alert"
          className="flex items-start gap-3 rounded-lg bg-red-50 px-4 py-3 text-sm text-red-800 ring-1 ring-inset ring-red-600/20 dark:bg-red-950/60 dark:text-red-200 dark:ring-red-500/30"
        >
          <AlertTriangleIcon size={18} className="mt-0.5 shrink-0" />
          <p>
            <span className="font-semibold">
              {activeThreats === 1
                ? '1 arquivo malicioso presente nesta estação.'
                : `${formatNumber(activeThreats)} arquivos maliciosos presentes nesta estação.`}
            </span>{' '}
            Veja a aba “Arquivos maliciosos”: o agente o{activeThreats === 1 ? '' : 's'} encontrou nas pastas
            de risco na última coleta.
          </p>
        </div>
      )}

      <FormErrorBanner message={verifyError} />
      {verification && <VerificationResult result={verification} />}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <Card title="Resumo" className="lg:col-span-1">
          <KeyValueList items={summaryItems} columns={1} />
        </Card>
        <Card flush className="min-w-0 lg:col-span-2">
          <Tabs
            items={tabs}
            aria-label="Inventário da estação"
            className="[&>[role=tablist]]:px-2 [&>[role=tablist]]:pt-2.5 [&>[role=tabpanel]]:p-5"
          />
        </Card>
      </div>
    </div>
  );
}
