import { Link } from 'react-router-dom';
import type { RemovedStationFindings, Station, StationListResponse } from '@/types';
import { api } from '@/services/api';
import { useAsync } from '@/hooks/useAsync';
import { useAuth } from '@/contexts/AuthContext';
import { ROUTE_ROLES } from '@/lib/roles';
import { formatDateTime, formatNumber, formatRelative } from '@/lib/format';
import { formatWindow, STATION_STATUS_CLASS, STATION_STATUS_DOT, STATION_STATUS_LABEL } from '@/lib/stations';
import { originHref } from '@/lib/vulnOrigin';
import {
  Button,
  Card,
  LinkButton,
  EmptyState,
  ErrorState,
  LoadingSpinner,
  PageHeader,
  Skeleton,
  StatCard,
  StatusPill,
  TBody,
  Table,
  Td,
  Th,
  THead,
  Tr,
} from '@/components';
import { KeyIcon, MonitorIcon, RefreshIcon } from '@/components/icons';

function StationRows({ items }: { items: Station[] }) {
  return (
    <TBody>
      {items.map((station) => (
        <Tr key={station.id} data-testid="station-row">
          <Td>
            <Link
              to={`/stations/${encodeURIComponent(station.id)}`}
              className="font-medium text-ink underline-offset-4 hover:underline dark:text-white"
            >
              {station.name}
            </Link>
            <div className="font-mono text-xs text-slate-500 dark:text-slate-400">{station.host}</div>
            {!!station.activeThreats && (
              <div
                className="mt-1 text-xs font-semibold text-red-700 dark:text-red-300"
                data-testid="station-threats"
              >
                {station.activeThreats === 1
                  ? '1 arquivo malicioso'
                  : `${formatNumber(station.activeThreats)} arquivos maliciosos`}
              </div>
            )}
          </Td>
          <Td>{station.os}</Td>
          <Td>
            <StatusPill
              label={STATION_STATUS_LABEL[station.status]}
              colorClass={STATION_STATUS_CLASS[station.status]}
              dotClass={STATION_STATUS_DOT[station.status]}
            />
          </Td>
          <Td className="whitespace-nowrap text-slate-500 dark:text-slate-400">
            <time dateTime={station.lastSeenAt} title={formatDateTime(station.lastSeenAt)}>
              {formatRelative(station.lastSeenAt)}
            </time>
          </Td>
          <Td align="right" className="tabular-nums">
            {station.inventoryAt ? formatNumber(station.softwareCount) : '—'}
          </Td>
          <Td align="right" className="tabular-nums">
            {station.inventoryAt ? formatNumber(station.portCount) : '—'}
          </Td>
          <Td align="right" className="tabular-nums" data-testid="station-open-findings">
            {/* DT37: nunca verificada (ou API sem o dado) é "—": zero diria "sem vulnerabilidade". */}
            {station.verifiedAt && station.findingsOpen !== null ? (
              <Link
                to={`/vulnerabilities?q=${encodeURIComponent(station.host)}`}
                className="underline-offset-4 hover:underline"
                aria-label={`${formatNumber(station.findingsOpen)} achados em aberto em ${station.name}`}
              >
                {formatNumber(station.findingsOpen)}
              </Link>
            ) : (
              '—'
            )}
          </Td>
        </Tr>
      ))}
    </TBody>
  );
}

function plural(count: number, singular: string, pluralForm: string): string {
  return `${formatNumber(count)} ${count === 1 ? singular : pluralForm}`;
}

/**
 * DT37: estações removidas que deixaram achados. Esses achados não aparecem em nenhuma estação
 * inscrita, mas entram nos totais de vulnerabilidades; aqui eles ganham um lugar e um link.
 */
function RemovedStationsCard({
  groups,
  findings,
}: {
  groups: RemovedStationFindings[];
  findings: StationListResponse['summary']['findings'];
}) {
  return (
    <Card
      title="Estações removidas"
      subtitle="Achados de estações que saíram do monitoramento; continuam nos totais de vulnerabilidades"
      href={originHref('removed_station')}
      hrefLabel="Ver achados"
      flush
      footer={
        findings ? (
          <p
            className="text-xs text-slate-500 dark:text-slate-400"
            data-testid="station-findings-reconciliation"
          >
            {plural(findings.stations.total, 'achado', 'achados')} de estações inscritas +{' '}
            {plural(findings.removedStations.total, 'achado', 'achados')} de estações removidas ={' '}
            <span className="font-semibold tabular-nums text-ink dark:text-white">
              {plural(findings.stations.total + findings.removedStations.total, 'achado', 'achados')} de
              estação
            </span>
          </p>
        ) : undefined
      }
    >
      <div className="overflow-x-auto">
        <Table>
          <THead>
            <tr>
              <Th>Estação</Th>
              <Th>Removida em</Th>
              <Th align="right">Achados</Th>
              <Th align="right">Em aberto</Th>
            </tr>
          </THead>
          <TBody>
            {groups.map((g) => (
              <Tr key={`${g.name ?? ''}|${g.host ?? ''}`} data-testid="removed-station-row">
                <Td>
                  <div className="font-medium text-ink dark:text-white">
                    {g.name ?? 'Estação sem identificação'}
                  </div>
                  <div className="font-mono text-xs text-slate-500 dark:text-slate-400">{g.host ?? '—'}</div>
                </Td>
                <Td className="whitespace-nowrap text-slate-500 dark:text-slate-400">
                  {g.removedAt ? (
                    <time dateTime={g.removedAt}>{formatDateTime(g.removedAt)}</time>
                  ) : (
                    'Data não registrada'
                  )}
                </Td>
                <Td align="right" className="tabular-nums">
                  {formatNumber(g.total)}
                </Td>
                <Td align="right" className="tabular-nums">
                  {formatNumber(g.open)}
                </Td>
              </Tr>
            ))}
          </TBody>
        </Table>
      </div>
    </Card>
  );
}

/**
 * Estações de trabalho monitoradas pelo agente osquery (B13): nome da máquina, sistema,
 * último contato e status online/offline, calculado pelo servidor a partir do último
 * contato. O detalhe de cada estação traz os programas instalados e as portas abertas.
 */
export default function StationListPage() {
  const { data, error, loading, reload } = useAsync<StationListResponse>(() => api.listStations(), []);

  const { hasRole } = useAuth();
  const canEnroll = hasRole(...ROUTE_ROLES.stationEnrollment);
  const items = data?.items ?? [];
  const summary = data?.summary;
  const removed = data?.removedStations ?? [];
  const removedCard =
    removed.length > 0 && summary ? (
      <RemovedStationsCard groups={removed} findings={summary.findings} />
    ) : null;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Estações monitoradas"
        description="Estações de trabalho com o agente osquery: sistema, último contato e inventário."
        actions={
          <>
            <Button
              variant="outline"
              leftIcon={<RefreshIcon size={16} />}
              loading={loading}
              onClick={() => void reload()}
            >
              Atualizar
            </Button>
            {canEnroll && (
              <LinkButton to="/stations/enroll" leftIcon={<KeyIcon size={16} />}>
                Vincular estação
              </LinkButton>
            )}
          </>
        }
        meta={
          summary ? (
            <span className="text-sm text-slate-600 dark:text-slate-300">
              {formatNumber(summary.online)} online · {formatNumber(summary.offline)} offline
            </span>
          ) : loading ? (
            <Skeleton className="h-5 w-40" />
          ) : null
        }
      />

      {error && !data ? (
        <ErrorState
          status={error.status}
          message={error.message}
          onRetry={() => void reload()}
          retrying={loading}
        />
      ) : !data || !summary ? (
        <LoadingSpinner label="Carregando estações…" />
      ) : items.length === 0 ? (
        <>
          <EmptyState
            icon={<MonitorIcon size={28} />}
            title="Nenhuma estação inscrita"
            description={
              canEnroll
                ? 'Gere um código em “Vincular estação” e use-o no instalador do agente: a estação aparece aqui depois da inscrição.'
                : 'Instale o agente na estação: ela aparece aqui depois da inscrição.'
            }
          />
          {/* DT37: sem estação inscrita, os achados das removidas ainda existem e contam. */}
          {removedCard}
        </>
      ) : (
        <>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <StatCard label="Estações" value={formatNumber(summary.total)} hint="Inscritas pelo agente" />
            <StatCard
              label="Online"
              value={formatNumber(summary.online)}
              hint={
                summary.offlineAfterSec > 0
                  ? `Contato nos últimos ${formatWindow(summary.offlineAfterSec)}`
                  : undefined
              }
            />
            <StatCard
              label="Offline"
              value={formatNumber(summary.offline)}
              tone={summary.offline > 0 ? 'medium' : 'neutral'}
              hint={summary.offline > 0 ? 'Sem contato do agente na janela' : 'Todas respondendo'}
            />
          </div>

          <Card title="Estações" subtitle="Por nome da máquina" flush>
            <div className="overflow-x-auto">
              <Table>
                <THead>
                  <tr>
                    <Th>Estação</Th>
                    <Th>Sistema operacional</Th>
                    <Th>Status</Th>
                    <Th>Último contato</Th>
                    <Th align="right">Programas</Th>
                    <Th align="right">Portas</Th>
                    <Th align="right">Achados abertos</Th>
                  </tr>
                </THead>
                <StationRows items={items} />
              </Table>
            </div>
          </Card>

          {removedCard}
        </>
      )}
    </div>
  );
}
