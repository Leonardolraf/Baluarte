import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { useSearchParams } from 'react-router-dom';
import type {
  FileScan,
  FileScanFilters,
  FileScanListResponse,
  FileScanOutcome,
  FileScanResult,
  ReceivedCampaignsResponse,
  SecondOpinion,
  SecondOpinionStatus,
} from '@/types';
import { api, FILE_SCAN_PAGE_SIZE } from '@/services/api';
import { useAsync } from '@/hooks/useAsync';
import { useAuth } from '@/contexts/useAuth';
import { cn } from '@/lib/cn';
import { isHttpError } from '@/lib/errors';
import { copyToClipboard } from '@/lib/clipboard';
import {
  CLEAN_VERDICT,
  FILE_TOO_LARGE_MESSAGE,
  MAX_FILE_SIZE_LABEL,
  fileScanErrorMessage,
  fileScanVerdict,
  unanalyzableLabel,
  formatBytes,
  isTooLarge,
  OWN_RULE_LABEL,
  secondOpinionText,
} from '@/lib/files';
import { formatDate, formatDateTime, formatNumber, formatRelative } from '@/lib/format';
import { SEVERITY_BADGE_CLASS } from '@/lib/severity';
import {
  Button,
  Card,
  EmptyState,
  ErrorState,
  FormErrorBanner,
  FormField,
  KeyValueList,
  LoadingSpinner,
  PageHeader,
  Pagination,
  Select,
  StatusPill,
  TableEmptyRow,
  TBody,
  Table,
  Td,
  Th,
  THead,
  Tr,
} from '@/components';
import {
  AlertTriangleIcon,
  CheckCircleIcon,
  CopyIcon,
  ExternalLinkIcon,
  FileScanIcon,
  InfoIcon,
  LockIcon,
  MailIcon,
  RefreshIcon,
  ShieldIcon,
  UploadIcon,
} from '@/components/icons';

type Phase = 'idle' | 'uploading' | 'analyzing';

/** Pílula neutra do veredito sem ameaça: cor é risco, e "sem ameaça conhecida" não é garantia. */
const CLEAN_PILL_CLASS =
  'bg-slate-50 text-slate-700 ring-slate-600/20 dark:bg-slate-800/60 dark:text-slate-200 dark:ring-slate-500/30';

function Sha256({ value }: { value: string }) {
  return (
    <span className="break-all font-mono text-xs">
      {value}
      <Button
        variant="ghost"
        size="sm"
        aria-label="Copiar SHA-256"
        title="Copiar SHA-256"
        className="-my-1.5 ml-1 align-middle"
        onClick={() => copyToClipboard(value, 'SHA-256 copiado')}
      >
        <CopyIcon size={14} />
      </Button>
    </span>
  );
}

/** Pílula da detecção que veio de uma regra YARA própria do Baluarte (B23), não do ClamAV. */
function OwnRulePill() {
  return (
    <StatusPill
      label={OWN_RULE_LABEL}
      title="Detectado por uma regra YARA escrita pela equipe do Baluarte, não por uma assinatura oficial do ClamAV"
      colorClass={CLEAN_PILL_CLASS}
      icon={<ShieldIcon size={12} />}
      data-testid="own-rule-label"
    />
  );
}

function OwnRuleNote() {
  return (
    <div className="mt-2 space-y-1">
      <OwnRulePill />
      <p className="text-sm">
        Esta detecção vem de uma regra própria do Baluarte para ameaças que as assinaturas oficiais não
        reconhecem (macro que roda ao abrir, script que baixa e executa, carga escondida em base64). É um
        padrão suspeito, não uma assinatura de vírus conhecido: a equipe de segurança confirma.
      </p>
    </div>
  );
}

function Verdict({ scan }: { scan: FileScan }) {
  if (scan.result === 'threat') {
    return (
      <div
        data-testid="file-verdict"
        data-result="threat"
        className={cn(
          'flex items-start gap-3 rounded-lg px-4 py-4 ring-1 ring-inset',
          SEVERITY_BADGE_CLASS.critical,
        )}
      >
        <AlertTriangleIcon size={22} className="mt-0.5 shrink-0" />
        <div className="min-w-0">
          {/*
            DT27: há dois motivos para o veredito ser "ameaça" — detecção, e arquivo que o
            antivírus não consegue analisar. Dizer "ameaça encontrada" no segundo caso seria
            afirmar o que ninguém sabe: nada foi identificado. O arquivo continua barrado (o
            aviso de não abrir vale igual), mas a tela não inventa uma detecção.
          */}
          <p className="text-base font-semibold">
            {unanalyzableLabel(scan.threat) ? 'Arquivo não analisável' : 'Ameaça encontrada'}
          </p>
          {unanalyzableLabel(scan.threat) ? (
            <p className="mt-1 text-sm font-medium" data-testid="file-unanalyzable">
              {unanalyzableLabel(scan.threat)}
            </p>
          ) : (
            <p className="mt-1 break-all font-mono text-sm font-semibold">
              {scan.threat ?? 'Não identificada'}
            </p>
          )}
          {scan.ownRule && <OwnRuleNote />}
          <p className="mt-2 text-sm">
            Não abra nem repasse este arquivo. Apague as cópias e avise a equipe de segurança.
          </p>
        </div>
      </div>
    );
  }
  return (
    <div
      data-testid="file-verdict"
      data-result="clean"
      className="flex items-start gap-3 rounded-lg bg-slate-50 px-4 py-4 ring-1 ring-inset ring-slate-200 dark:bg-slate-800/60 dark:ring-slate-700"
    >
      <CheckCircleIcon size={22} className="mt-0.5 shrink-0 text-ink dark:text-white" />
      <div className="min-w-0">
        <p className="text-base font-semibold text-ink dark:text-white">{CLEAN_VERDICT}</p>
        <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
          O antivírus compara o arquivo com assinaturas de ameaças já catalogadas. Isso não prova que ele é
          confiável: na dúvida, confirme a origem antes de abrir.
        </p>
      </div>
    </div>
  );
}

/** Cor da segunda opinião: risco só quando o VirusTotal detectou algo; o resto é neutro. */
const SECOND_OPINION_CLASS: Record<SecondOpinionStatus, string> = {
  malicious: SEVERITY_BADGE_CLASS.critical,
  suspicious: SEVERITY_BADGE_CLASS.high,
  no_detection: CLEAN_PILL_CLASS,
  unknown: CLEAN_PILL_CLASS,
  unavailable: CLEAN_PILL_CLASS,
  disabled: CLEAN_PILL_CLASS,
};

function VirusTotalLink({ opinion }: { opinion: SecondOpinion }) {
  return (
    <a
      href={opinion.link}
      target="_blank"
      rel="noreferrer noopener"
      className="inline-flex items-center gap-1.5 text-sm font-medium text-ink underline-offset-4 hover:underline dark:text-white"
    >
      Ver relatório do hash no VirusTotal
      <ExternalLinkIcon size={14} className="shrink-0" />
      <span className="sr-only">(abre em nova aba)</span>
    </a>
  );
}

/**
 * Segunda opinião do VirusTotal (B20), abaixo do veredito: só o hash foi consultado, e ela não
 * muda o resultado do antivírus. Desconhecido e indisponível ganham texto próprio.
 */
function SecondOpinionPanel({ opinion }: { opinion: SecondOpinion | null }) {
  if (!opinion) return null;
  const text = secondOpinionText(opinion);
  const detected = opinion.status === 'malicious' || opinion.status === 'suspicious';
  return (
    <div
      data-testid="second-opinion"
      data-status={opinion.status}
      className={cn(
        'rounded-lg px-4 py-3 ring-1 ring-inset',
        detected ? SECOND_OPINION_CLASS[opinion.status] : 'ring-slate-200 dark:ring-slate-700',
      )}
    >
      <p className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
        Segunda opinião · VirusTotal
      </p>
      <div className="mt-2 flex items-start gap-2">
        {detected ? (
          <AlertTriangleIcon size={18} className="mt-0.5 shrink-0" />
        ) : (
          <InfoIcon size={18} className="mt-0.5 shrink-0 text-slate-500 dark:text-slate-400" />
        )}
        <div className="min-w-0 space-y-1">
          <p className={cn('text-sm font-semibold', !detected && 'text-ink dark:text-white')}>{text.title}</p>
          <p className={cn('text-sm', !detected && 'text-slate-600 dark:text-slate-300')}>{text.detail}</p>
          {opinion.checkedAt && (
            <p className={cn('text-xs', !detected && 'text-slate-500 dark:text-slate-400')}>
              Consultado em {formatDateTime(opinion.checkedAt)}
            </p>
          )}
          {opinion.status !== 'disabled' && (
            <div className="pt-1">
              <VirusTotalLink opinion={opinion} />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function ResultCard({ outcome }: { outcome: FileScanOutcome }) {
  const { scan } = outcome;
  return (
    <Card title="Resultado da análise" subtitle={scan.name}>
      <div className="space-y-5">
        <Verdict scan={scan} />
        <SecondOpinionPanel opinion={scan.secondOpinion} />
        <KeyValueList
          columns={2}
          items={[
            { label: 'Nome', value: <span className="break-all">{scan.name}</span> },
            {
              label: 'Tamanho',
              value: `${formatBytes(scan.size)} (${formatNumber(scan.size)} bytes)`,
            },
            { label: 'Analisado em', value: formatDateTime(scan.scannedAt) },
            { label: 'SHA-256', value: <Sha256 value={scan.sha256} /> },
            ...(scan.campaign
              ? [
                  {
                    label: 'Anexo da campanha',
                    value: <span data-testid="result-campaign">{scan.campaign.name}</span>,
                  },
                ]
              : []),
          ]}
        />
      </div>
    </Card>
  );
}

type ResultFilter = '' | FileScanResult;

const RESULT_FILTER_LABEL: Record<FileScanResult, string> = {
  threat: 'Com ameaça',
  clean: 'Sem ameaça conhecida',
};

const PAGE_SIZE_OPTIONS = [10, 20, 50, 100];

function ResultFilterBar({
  value,
  onChange,
}: {
  value: ResultFilter;
  onChange: (value: ResultFilter) => void;
}) {
  const id = `${useId()}-result`;
  return (
    <div className="border-b border-slate-100 px-5 py-4 dark:border-slate-800">
      <FormField label="Resultado" htmlFor={id} className="sm:max-w-xs">
        <Select id={id} value={value} onChange={(event) => onChange(event.target.value as ResultFilter)}>
          <option value="">Todos os resultados</option>
          <option value="threat">{RESULT_FILTER_LABEL.threat}</option>
          <option value="clean">{RESULT_FILTER_LABEL.clean}</option>
        </Select>
      </FormField>
    </div>
  );
}

function HistoryTable({
  items,
  showUser,
  emptyRow,
}: {
  items: FileScan[];
  showUser: boolean;
  emptyRow: ReactNode;
}) {
  return (
    <div className="overflow-x-auto">
      <Table>
        <THead>
          <tr>
            <Th>Arquivo</Th>
            <Th>Resultado</Th>
            <Th>VirusTotal</Th>
            <Th>SHA-256</Th>
            {showUser && <Th>Enviado por</Th>}
            <Th>Analisado</Th>
          </tr>
        </THead>
        <TBody>
          {items.length === 0 && <TableEmptyRow colSpan={showUser ? 6 : 5}>{emptyRow}</TableEmptyRow>}
          {items.map((scan) => (
            <Tr key={scan.id} data-testid="file-history-row" data-result={scan.result}>
              <Td>
                <div className="break-all font-medium text-ink dark:text-white">{scan.name}</div>
                <div className="text-xs text-slate-500 dark:text-slate-400">{formatBytes(scan.size)}</div>
                {scan.campaign && (
                  <div
                    className="mt-0.5 flex items-center gap-1 text-xs text-slate-500 dark:text-slate-400"
                    data-testid="history-campaign"
                  >
                    <MailIcon size={12} className="shrink-0" />
                    <span>Anexo da campanha {scan.campaign.name}</span>
                  </div>
                )}
              </Td>
              <Td>
                {scan.result === 'threat' ? (
                  <div className="flex flex-col items-start gap-1">
                    <StatusPill
                      label={
                        unanalyzableLabel(scan.threat)
                          ? 'Não analisável'
                          : `Ameaça: ${scan.threat ?? 'não identificada'}`
                      }
                      title={unanalyzableLabel(scan.threat) ?? undefined}
                      colorClass={SEVERITY_BADGE_CLASS.critical}
                      icon={<AlertTriangleIcon size={12} />}
                    />
                    {scan.ownRule && <OwnRulePill />}
                  </div>
                ) : (
                  <StatusPill label="Sem ameaça conhecida" colorClass={CLEAN_PILL_CLASS} />
                )}
              </Td>
              <Td>
                {scan.secondOpinion ? (
                  <StatusPill
                    label={secondOpinionText(scan.secondOpinion).short}
                    title={secondOpinionText(scan.secondOpinion).title}
                    colorClass={SECOND_OPINION_CLASS[scan.secondOpinion.status]}
                  />
                ) : (
                  <span
                    className="text-slate-500 dark:text-slate-400"
                    title="Análise anterior à segunda opinião"
                  >
                    —
                  </span>
                )}
              </Td>
              <Td>
                <span className="font-mono text-xs text-slate-600 dark:text-slate-300" title={scan.sha256}>
                  {scan.sha256.slice(0, 12)}…
                </span>
              </Td>
              {showUser && (
                <Td>
                  {scan.uploadedBy ? (
                    <>
                      <div className="text-ink dark:text-white">{scan.uploadedBy.name}</div>
                      <div className="font-mono text-xs text-slate-500 dark:text-slate-400">
                        {scan.uploadedBy.email}
                      </div>
                    </>
                  ) : (
                    <span className="text-slate-500 dark:text-slate-400">—</span>
                  )}
                </Td>
              )}
              <Td className="whitespace-nowrap text-slate-500 dark:text-slate-400">
                <time dateTime={scan.scannedAt} title={formatDateTime(scan.scannedAt)}>
                  {formatRelative(scan.scannedAt)}
                </time>
              </Td>
            </Tr>
          ))}
        </TBody>
      </Table>
    </div>
  );
}

/**
 * Análise de arquivos (B05): o usuário envia um arquivo, o servidor o passa pelo antivírus
 * (ClamAV, B04), responde o veredito e descarta o arquivo — só o hash e o resultado ficam
 * no histórico. Aberta aos três perfis; operadores veem quem enviou cada análise.
 */
export default function FileAnalysisPage() {
  const { hasRole } = useAuth();
  const operator = hasRole('admin', 'analyst');
  // B17: filtro por resultado e paginação vão para o servidor (o histórico não vem inteiro).
  const [resultFilter, setResultFilter] = useState<ResultFilter>('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(FILE_SCAN_PAGE_SIZE);
  const query = useMemo<FileScanFilters>(
    () => ({ result: resultFilter || undefined, page, pageSize }),
    [resultFilter, page, pageSize],
  );
  const queryKey = JSON.stringify(query);
  const { data, error, loading, reload, setData } = useAsync<FileScanListResponse>(
    () => api.listFileScans(query),
    [queryKey],
    { keepPreviousData: true },
  );

  // Filtro novo ou tamanho novo: volta para a primeira página.
  const changeResultFilter = (next: ResultFilter) => {
    setResultFilter(next);
    setPage(1);
  };
  const changePageSize = (size: number) => {
    setPageSize(size);
    setPage(1);
  };

  // B23: anexo suspeito recebido numa campanha. `?campanha=<id do destinatário>` (tela do
  // treinamento, com login) ou `?link=<token do e-mail>` (páginas públicas do treinamento e do
  // reporte, depois do login) pré-selecionam a campanha. Os dois saem da barra depois de usados.
  const [searchParams, setSearchParams] = useSearchParams();
  const [initialLink] = useState(() => searchParams.get('link')?.trim() || undefined);
  const [initialEvent] = useState(() => searchParams.get('campanha')?.trim() || '');
  const received = useAsync<ReceivedCampaignsResponse>(() => api.listReceivedCampaigns(initialLink), []);
  const receivedCampaigns = received.data?.items ?? [];
  const [campaignEventId, setCampaignEventId] = useState('');
  const [campaignNotFound, setCampaignNotFound] = useState(false);
  const preselected = useRef(false);
  const campaignSelectId = `${useId()}-campaign`;

  useEffect(() => {
    if (preselected.current || (!received.data && !received.error)) return;
    // Gate de ciência (403 CIENCIA_AVISO_PENDENTE): a tela está saindo para o aviso e volta com a
    // mesma query depois dele. Consumir `?link=`/`?campanha=` aqui apagaria a campanha da volta.
    if (isHttpError(received.error) && received.error.code === 'CIENCIA_AVISO_PENDENTE') return;
    preselected.current = true;
    const items = received.data?.items ?? [];
    const wanted = items.some((c) => c.id === initialEvent) ? initialEvent : (received.data?.selected ?? '');
    if (wanted) setCampaignEventId(wanted);
    // Só o link do e-mail avisa: `?campanha=` que não casa (ex.: treinamento sem campanha) só não pré-seleciona.
    else if (initialLink) setCampaignNotFound(true);
    if (searchParams.has('link') || searchParams.has('campanha')) {
      const next = new URLSearchParams(searchParams);
      next.delete('link');
      next.delete('campanha');
      setSearchParams(next, { replace: true });
    }
  }, [received.data, received.error, initialEvent, initialLink, searchParams, setSearchParams]);

  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [phase, setPhase] = useState<Phase>('idle');
  const [progress, setProgress] = useState(0);
  const [current, setCurrent] = useState<{ name: string; size: number } | null>(null);
  const [outcome, setOutcome] = useState<FileScanOutcome | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const busy = phase !== 'idle';

  function openPicker() {
    if (!busy) inputRef.current?.click();
  }

  async function analyze(file: File) {
    if (busy) return;
    setOutcome(null);
    setUploadError(null);
    setCurrent({ name: file.name, size: file.size });
    if (isTooLarge(file.size)) {
      setUploadError(`${FILE_TOO_LARGE_MESSAGE} "${file.name}" tem ${formatBytes(file.size)}.`);
      return;
    }
    setPhase('uploading');
    setProgress(0);
    let result: FileScanOutcome;
    try {
      result = await api.analyzeFile(file, {
        onProgress: (percent) => {
          setProgress(percent);
          if (percent >= 100) setPhase('analyzing');
        },
        campaignEventId: campaignEventId || undefined,
      });
      setOutcome(result);
    } catch (err) {
      setUploadError(fileScanErrorMessage(err));
      return;
    } finally {
      // O veredito já está na tela: a próxima escolha de arquivo vale desde já, sem esperar o
      // histórico recarregar (antes, um arquivo escolhido nesse intervalo era ignorado).
      setPhase('idle');
      if (inputRef.current) inputRef.current.value = '';
    }
    if (campaignEventId) void received.reload();
    // A análise nova é a mais recente: aparece no topo da primeira página (se passar no filtro).
    if (page !== 1) {
      setPage(1);
      return;
    }
    try {
      setData(await api.listFileScans(query));
    } catch {
      // Lista indisponível agora: a análise nova entra no topo do que já estava na tela.
      if (!resultFilter || result.scan.result === resultFilter) {
        setData((previous) => ({
          items: [result.scan, ...(previous?.items ?? [])].slice(0, pageSize),
          total: (previous?.total ?? 0) + 1,
          page: 1,
          pageSize,
        }));
      }
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      openPicker();
    }
  }

  function onDragOver(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    if (!busy) setDragging(true);
  }

  function onDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setDragging(false);
    const file = event.dataTransfer?.files?.[0];
    if (file) void analyze(file);
  }

  const announcement = busy
    ? phase === 'uploading'
      ? `Enviando ${current?.name ?? 'arquivo'}…`
      : `Analisando ${current?.name ?? 'arquivo'}…`
    : outcome
      ? `${fileScanVerdict(outcome.scan)}. Arquivo ${outcome.scan.name}.${
          outcome.scan.secondOpinion
            ? ` VirusTotal: ${secondOpinionText(outcome.scan.secondOpinion).title}.`
            : ''
        }`
      : '';

  const items = data?.items ?? [];
  const total = data?.total ?? 0;
  const filterLabel = resultFilter ? RESULT_FILTER_LABEL[resultFilter].toLowerCase() : '';

  return (
    <div className="space-y-6">
      <PageHeader
        title="Análise de arquivos"
        description="Confira um arquivo recebido contra as assinaturas de ameaças conhecidas do antivírus antes de abri-lo."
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

      <Card title="Enviar arquivo" subtitle={`Um arquivo por vez, até ${MAX_FILE_SIZE_LABEL}.`}>
        <div className="space-y-4">
          <p
            id="file-privacy"
            className="flex items-start gap-2 text-sm text-slate-600 dark:text-slate-300"
            data-testid="file-privacy"
          >
            <LockIcon size={16} className="mt-0.5 shrink-0" />
            <span>
              O arquivo é analisado e descartado em seguida: ele não fica guardado. Só o hash (SHA-256) e o
              resultado ficam no histórico. Para a segunda opinião, só o hash é consultado no VirusTotal: o
              arquivo nunca é enviado a ele.
            </span>
          </p>

          {receivedCampaigns.length > 0 && (
            <FormField
              label="Este arquivo veio num e-mail de campanha?"
              htmlFor={campaignSelectId}
              hint="Ligue o anexo à campanha em que você o recebeu: a equipe de segurança vê de onde ele veio e o veredito no relatório da campanha."
              className="sm:max-w-xl"
            >
              <Select
                id={campaignSelectId}
                value={campaignEventId}
                disabled={busy}
                data-testid="file-campaign"
                aria-describedby={`${campaignSelectId}-hint`}
                onChange={(event) => {
                  setCampaignEventId(event.target.value);
                  setCampaignNotFound(false);
                }}
              >
                <option value="">Não, é um envio avulso</option>
                {receivedCampaigns.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.campaign.name}
                    {c.receivedAt ? ` · recebida em ${formatDate(c.receivedAt)}` : ''}
                  </option>
                ))}
              </Select>
            </FormField>
          )}
          {campaignNotFound && (
            <p
              role="status"
              data-testid="file-campaign-missing"
              className="flex items-start gap-2 text-sm text-slate-600 dark:text-slate-300"
            >
              <InfoIcon size={16} className="mt-0.5 shrink-0" />
              <span>
                A campanha do link não está entre as que você recebeu nesta conta. Você ainda pode enviar o
                arquivo como envio avulso.
              </span>
            </p>
          )}

          <div
            role="button"
            tabIndex={busy ? -1 : 0}
            aria-disabled={busy || undefined}
            aria-label="Escolher arquivo para análise. Você também pode arrastar e soltar um arquivo aqui."
            aria-describedby="file-drop-hint file-privacy"
            data-testid="file-dropzone"
            data-dragging={dragging || undefined}
            onClick={openPicker}
            onKeyDown={onKeyDown}
            onDragEnter={onDragOver}
            onDragOver={onDragOver}
            onDragLeave={() => setDragging(false)}
            onDrop={onDrop}
            className={cn(
              'flex flex-col items-center justify-center gap-3 rounded-lg border-2 border-dashed px-5 py-10 text-center transition-colors',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink focus-visible:ring-offset-2 dark:focus-visible:ring-white dark:focus-visible:ring-offset-slate-900',
              dragging
                ? 'border-ink bg-slate-100 dark:border-white dark:bg-slate-800'
                : 'border-slate-300 hover:border-slate-400 dark:border-slate-700 dark:hover:border-slate-500',
              busy ? 'cursor-wait opacity-70' : 'cursor-pointer',
            )}
          >
            <UploadIcon size={28} className="text-slate-500 dark:text-slate-400" />
            <p className="text-sm font-medium text-ink dark:text-white">
              {dragging ? 'Solte para analisar' : 'Arraste e solte um arquivo aqui'}
            </p>
            <span className="inline-flex h-10 items-center rounded-lg bg-ink px-4 text-sm font-semibold text-white dark:bg-white dark:text-ink">
              Escolher arquivo
            </span>
            <p id="file-drop-hint" className="text-xs text-slate-500 dark:text-slate-400">
              Qualquer tipo de arquivo, até {MAX_FILE_SIZE_LABEL}. A análise começa assim que o arquivo é
              escolhido.
            </p>
          </div>
          <input
            ref={inputRef}
            type="file"
            hidden
            data-testid="file-input"
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) void analyze(file);
            }}
          />

          {busy && (
            <div className="space-y-2" data-testid="file-upload-progress">
              <div className="flex items-center justify-between gap-3 text-sm">
                <span className="min-w-0 truncate text-ink dark:text-white">
                  {phase === 'uploading' ? 'Enviando' : 'Analisando'}{' '}
                  <span className="font-mono text-xs">{current?.name}</span>
                </span>
                <span className="tabular-nums text-slate-500 dark:text-slate-400">
                  {phase === 'uploading' ? `${progress}%` : 'no antivírus…'}
                </span>
              </div>
              <div
                role="progressbar"
                aria-label="Envio do arquivo"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={progress}
                aria-valuetext={
                  phase === 'uploading' ? `${progress}% enviado` : 'Envio concluído, analisando'
                }
                className="h-1.5 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800"
              >
                <div
                  className={cn(
                    'h-full rounded-full bg-ink transition-all dark:bg-white',
                    phase === 'analyzing' && 'animate-pulse',
                  )}
                  style={{ width: `${phase === 'analyzing' ? 100 : progress}%` }}
                />
              </div>
            </div>
          )}

          <FormErrorBanner message={uploadError} />

          <div className="sr-only" aria-live="polite" aria-atomic="true" data-testid="file-scan-announcer">
            {announcement}
          </div>
        </div>
      </Card>

      {outcome && <ResultCard outcome={outcome} />}

      {error && !data ? (
        <ErrorState
          status={error.status}
          message={error.message}
          onRetry={() => void reload()}
          retrying={loading}
        />
      ) : !data ? (
        <LoadingSpinner label="Carregando análises…" />
      ) : total === 0 && !resultFilter && !loading ? (
        <EmptyState
          icon={<FileScanIcon size={28} />}
          title="Nenhuma análise ainda"
          description="Envie um arquivo acima para fazer a primeira análise."
        />
      ) : (
        <Card
          title="Análises anteriores"
          subtitle={
            operator
              ? 'Todas as análises da empresa, mais recentes primeiro'
              : 'Suas análises, mais recentes primeiro'
          }
          flush
          aria-busy={loading || undefined}
          data-testid="file-history"
        >
          <ResultFilterBar value={resultFilter} onChange={changeResultFilter} />
          {error && (
            <p
              role="alert"
              className="border-b border-slate-100 px-5 py-3 text-sm text-slate-700 dark:border-slate-800 dark:text-slate-200"
            >
              {error.message}
            </p>
          )}
          <div className={cn(loading && 'opacity-60 transition-opacity')}>
            <HistoryTable
              items={items}
              showUser={operator}
              emptyRow={
                <>
                  <p>{filterLabel ? `Nenhuma análise ${filterLabel}.` : 'Nenhuma análise nesta página.'}</p>
                  {resultFilter && (
                    <Button variant="ghost" size="sm" className="mt-2" onClick={() => changeResultFilter('')}>
                      Limpar filtro
                    </Button>
                  )}
                </>
              }
            />
          </div>
          {loading && (
            <p role="status" className="sr-only">
              Carregando análises…
            </p>
          )}
          {total > 0 && (
            <Pagination
              page={page}
              pageSize={pageSize}
              total={total}
              onPageChange={setPage}
              onPageSizeChange={changePageSize}
              pageSizeOptions={PAGE_SIZE_OPTIONS}
            />
          )}
        </Card>
      )}
    </div>
  );
}
