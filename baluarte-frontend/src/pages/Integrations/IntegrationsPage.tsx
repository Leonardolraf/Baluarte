import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import type { ApiToken, ApiTokenIssued, ApiTokenListResponse, ApiTokenScope } from '@/types';
import { api } from '@/services/api';
import { useAsync } from '@/hooks/useAsync';
import { errorMessage, isHttpError } from '@/lib/errors';
import { copyToClipboard } from '@/lib/clipboard';
import { formatDateTime } from '@/lib/format';
import {
  API_TOKEN_DEFAULT_VALIDITY,
  API_TOKEN_REVOKED_MESSAGE,
  API_TOKEN_SAVE_WARNING,
  API_TOKEN_SCOPES,
  API_TOKEN_SCOPE_HINT,
  API_TOKEN_SCOPE_LABEL,
  API_TOKEN_STATE_CLASS,
  API_TOKEN_STATE_LABEL,
  API_TOKEN_VALIDITY_OPTIONS,
} from '@/lib/apiTokens';
import { notify } from '@/store/uiStore';
import {
  Button,
  Card,
  Checkbox,
  EmptyState,
  ErrorState,
  FormErrorBanner,
  FormField,
  Input,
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
import { AlertTriangleIcon, CopyIcon, KeyIcon, RefreshIcon } from '@/components/icons';

type Field = 'description' | 'scopes' | 'validity';

/** Campo do formulário que recebe o erro da API (o resto vai para o banner). */
const FIELD_BY_CODE: Record<string, Field> = {
  DESCRICAO_INVALIDA: 'description',
  ESCOPOS_INVALIDOS: 'scopes',
  VALIDADE_INVALIDA: 'validity',
};

/**
 * Janela modal acessível (foco preso, Esc fecha quando permitido), no mesmo padrão da confirmação
 * de exclusão de usuário.
 */
function Dialog({
  title,
  description,
  onClose,
  closable = true,
  children,
  testId,
}: {
  title: string;
  description: ReactNode;
  onClose: () => void;
  closable?: boolean;
  children: ReactNode;
  testId?: string;
}) {
  const titleId = useId();
  const descriptionId = useId();
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    ref.current?.querySelector<HTMLElement>('[data-autofocus]')?.focus();
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && closable) {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key !== 'Tab' || !ref.current) return;
      const focusable = Array.from(
        ref.current.querySelectorAll<HTMLElement>('button:not([disabled]), input'),
      );
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (!first || !last) return;
      const active = document.activeElement;
      const outside = !ref.current.contains(active);
      if (event.shiftKey && (active === first || outside)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (active === last || outside)) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [closable, onClose]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-[1px] dark:bg-slate-950/70">
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        data-testid={testId}
        className="surface w-full max-w-xl animate-fade-in p-5"
      >
        <h2 id={titleId} className="text-base font-semibold text-ink dark:text-white">
          {title}
        </h2>
        <div id={descriptionId} className="mt-1 text-sm text-slate-500 dark:text-slate-400">
          {description}
        </div>
        <div className="mt-4">{children}</div>
      </div>
    </div>
  );
}

/** Modal do token recém-gerado: a única vez em que ele aparece (o servidor guarda só o hash). */
function IssuedTokenDialog({ issued, onClose }: { issued: ApiTokenIssued; onClose: () => void }) {
  return (
    <Dialog
      title="Token de API gerado"
      description={<>Para a integração “{issued.description}”.</>}
      onClose={onClose}
      testId="api-token-issued"
    >
      <div className="flex flex-col gap-4">
        <p
          role="alert"
          className="flex gap-2 rounded-lg bg-amber-50 p-3 text-sm font-medium text-amber-900 ring-1 ring-inset ring-amber-600/20 dark:bg-amber-950/60 dark:text-amber-200"
        >
          <AlertTriangleIcon size={18} className="mt-0.5 shrink-0" />
          {API_TOKEN_SAVE_WARNING}
        </p>
        <label htmlFor="api-token-value" className="sr-only">
          Token de API
        </label>
        <input
          id="api-token-value"
          data-testid="api-token-value"
          readOnly
          value={issued.token}
          onFocus={(e) => e.currentTarget.select()}
          className="input-base w-full font-mono text-xs"
          spellCheck={false}
        />
        <div className="text-xs text-slate-500 dark:text-slate-400">
          Use no cabeçalho <code className="font-mono">Authorization: Bearer &lt;token&gt;</code>. Vale até{' '}
          <time dateTime={issued.expiresAt}>{formatDateTime(issued.expiresAt)}</time>, só para leitura de:{' '}
          {issued.scopes.map((s) => API_TOKEN_SCOPE_LABEL[s]).join(', ')}.
        </div>
        <div className="flex flex-wrap justify-end gap-2">
          <Button
            variant="outline"
            leftIcon={<CopyIcon size={16} />}
            onClick={() => copyToClipboard(issued.token, 'Token copiado')}
            data-autofocus
          >
            Copiar token
          </Button>
          <Button onClick={onClose}>Já salvei o token</Button>
        </div>
      </div>
    </Dialog>
  );
}

function ConfirmRevokeDialog({
  token,
  busy,
  onCancel,
  onConfirm,
}: {
  token: ApiToken;
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <Dialog
      title={`Revogar o token “${token.description}”?`}
      description="O token deixa de valer na hora: as integrações que o usam passam a receber 401. Não dá para desfazer."
      onClose={onCancel}
      closable={!busy}
      testId="api-token-revoke-dialog"
    >
      <div className="flex justify-end gap-2">
        <Button variant="outline" onClick={onCancel} disabled={busy} data-autofocus>
          Cancelar
        </Button>
        <Button variant="danger" onClick={onConfirm} loading={busy}>
          Revogar
        </Button>
      </div>
    </Dialog>
  );
}

function TokenRows({ items, onRevoke }: { items: ApiToken[]; onRevoke: (item: ApiToken) => void }) {
  return (
    <TBody>
      {items.map((item) => (
        <Tr key={item.id} data-testid="api-token-row">
          <Td>
            <div className="font-medium text-ink dark:text-white">{item.description}</div>
            <div className="font-mono text-xs text-slate-500 dark:text-slate-400">…{item.lastChars}</div>
          </Td>
          <Td className="text-slate-600 dark:text-slate-300">
            {item.scopes.map((s) => API_TOKEN_SCOPE_LABEL[s]).join(', ')}
          </Td>
          <Td>
            <StatusPill
              label={API_TOKEN_STATE_LABEL[item.state]}
              colorClass={API_TOKEN_STATE_CLASS[item.state]}
            />
          </Td>
          <Td className="whitespace-nowrap text-slate-500 dark:text-slate-400">
            <time dateTime={item.createdAt}>{formatDateTime(item.createdAt)}</time>
          </Td>
          <Td className="whitespace-nowrap text-slate-500 dark:text-slate-400">
            {item.lastUsedAt ? (
              <time dateTime={item.lastUsedAt}>{formatDateTime(item.lastUsedAt)}</time>
            ) : (
              'Nunca usado'
            )}
          </Td>
          <Td className="whitespace-nowrap text-slate-500 dark:text-slate-400">
            <time dateTime={item.expiresAt}>{formatDateTime(item.expiresAt)}</time>
          </Td>
          <Td align="right">
            {item.state === 'active' ? (
              <Button
                variant="outline"
                size="sm"
                onClick={() => onRevoke(item)}
                aria-label={`Revogar o token ${item.description}`}
              >
                Revogar
              </Button>
            ) : null}
          </Td>
        </Tr>
      ))}
    </TBody>
  );
}

/**
 * Integrações (W03, US-014, só Administrador): gera tokens de acesso da API REST externa
 * (/api/v1, só leitura, por escopo) para SIEM, planilhas e scripts, mostra o token uma única vez
 * e lista os tokens com descrição, criação, último uso, validade e a opção de revogar.
 */
export default function IntegrationsPage() {
  const list = useAsync<ApiTokenListResponse>(() => api.listApiTokens(), []);
  const [description, setDescription] = useState('');
  const [scopes, setScopes] = useState<ApiTokenScope[]>([]);
  const [validity, setValidity] = useState<number>(API_TOKEN_DEFAULT_VALIDITY);
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<Field, string>>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [issued, setIssued] = useState<ApiTokenIssued | null>(null);
  const [toRevoke, setToRevoke] = useState<ApiToken | null>(null);
  const [revoking, setRevoking] = useState(false);

  const toggleScope = (scope: ApiTokenScope, checked: boolean) =>
    setScopes((atual) => (checked ? [...atual, scope] : atual.filter((s) => s !== scope)));

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setFormError(null);
    const erros: Partial<Record<Field, string>> = {};
    if (!description.trim()) erros.description = 'Informe a descrição da integração.';
    if (scopes.length === 0) erros.scopes = 'Escolha ao menos um escopo.';
    setFieldErrors(erros);
    if (Object.keys(erros).length) return;
    setSubmitting(true);
    try {
      // Ordem fixa dos escopos, a da lista, qualquer que tenha sido a ordem dos cliques.
      const ordered = API_TOKEN_SCOPES.filter((s) => scopes.includes(s));
      setIssued(await api.createApiToken({ description, scopes: ordered, validityDays: validity }));
      setDescription('');
      setScopes([]);
      setValidity(API_TOKEN_DEFAULT_VALIDITY);
      void list.reload();
    } catch (err) {
      const field = isHttpError(err) ? FIELD_BY_CODE[err.code ?? ''] : undefined;
      if (field) setFieldErrors({ [field]: errorMessage(err) });
      else setFormError(errorMessage(err, 'Não foi possível gerar o token.'));
    } finally {
      setSubmitting(false);
    }
  };

  const onConfirmRevoke = async () => {
    if (!toRevoke) return;
    setRevoking(true);
    try {
      await api.revokeApiToken(toRevoke.id);
      notify.success(API_TOKEN_REVOKED_MESSAGE);
    } catch (err) {
      notify.error(errorMessage(err, 'Não foi possível revogar o token.'));
    } finally {
      setRevoking(false);
      setToRevoke(null);
      void list.reload();
    }
  };

  const items = list.data?.items ?? [];

  return (
    <div className="space-y-6">
      <PageHeader
        title="Integrações"
        description="Tokens de acesso da API REST externa, só para leitura, para ferramentas como SIEM e planilhas."
      />

      {issued && <IssuedTokenDialog issued={issued} onClose={() => setIssued(null)} />}
      {toRevoke && (
        <ConfirmRevokeDialog
          token={toRevoke}
          busy={revoking}
          onCancel={() => setToRevoke(null)}
          onConfirm={() => void onConfirmRevoke()}
        />
      )}

      <Card title="Gerar Token de API" subtitle="O token aparece uma única vez, logo depois de gerado">
        <form
          onSubmit={(e) => void onSubmit(e)}
          noValidate
          className="space-y-4"
          aria-label="Gerar token de API"
        >
          <FormErrorBanner message={formError} />
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div className="sm:col-span-2">
              <FormField
                label="Descrição"
                htmlFor="api-token-description"
                required
                error={fieldErrors.description}
              >
                <Input
                  id="api-token-description"
                  value={description}
                  maxLength={100}
                  onChange={(e) => setDescription(e.target.value)}
                  invalid={!!fieldErrors.description}
                  aria-describedby={fieldErrors.description ? 'api-token-description-error' : undefined}
                  placeholder="Integração SIEM"
                  autoComplete="off"
                />
              </FormField>
            </div>
            <FormField label="Validade" htmlFor="api-token-validity" error={fieldErrors.validity}>
              <Select
                id="api-token-validity"
                value={validity}
                onChange={(e) => setValidity(Number(e.target.value))}
              >
                {API_TOKEN_VALIDITY_OPTIONS.map((d) => (
                  <option key={d} value={d}>
                    {d} dias
                  </option>
                ))}
              </Select>
            </FormField>
          </div>
          <fieldset aria-describedby={fieldErrors.scopes ? 'api-token-scopes-error' : undefined}>
            <legend className="mb-2 text-sm font-medium text-ink dark:text-white">
              Escopos (somente leitura)
            </legend>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {API_TOKEN_SCOPES.map((scope) => (
                <Checkbox
                  key={scope}
                  label={API_TOKEN_SCOPE_LABEL[scope]}
                  description={API_TOKEN_SCOPE_HINT[scope]}
                  checked={scopes.includes(scope)}
                  onChange={(e) => toggleScope(scope, e.target.checked)}
                />
              ))}
            </div>
            {fieldErrors.scopes && (
              <p
                id="api-token-scopes-error"
                role="alert"
                className="mt-2 text-sm text-red-600 dark:text-red-400"
              >
                {fieldErrors.scopes}
              </p>
            )}
          </fieldset>
          <div className="flex justify-end">
            <Button type="submit" loading={submitting} leftIcon={<KeyIcon size={16} />}>
              Gerar Token de API
            </Button>
          </div>
        </form>
      </Card>

      <Card
        title="Tokens gerados"
        subtitle={
          list.data && list.data.total > items.length
            ? `Os ${items.length} mais recentes de ${list.data.total}`
            : 'Mais recentes primeiro'
        }
        actions={
          <Button
            variant="ghost"
            size="sm"
            leftIcon={<RefreshIcon size={14} />}
            loading={list.loading}
            onClick={() => void list.reload()}
          >
            Atualizar
          </Button>
        }
        flush
      >
        {list.error && !list.data ? (
          <div className="p-4">
            <ErrorState
              status={list.error.status}
              message={list.error.message}
              onRetry={() => void list.reload()}
              retrying={list.loading}
            />
          </div>
        ) : !list.data ? (
          <LoadingSpinner label="Carregando tokens…" />
        ) : items.length === 0 ? (
          <EmptyState
            icon={<KeyIcon size={28} />}
            title="Nenhum token gerado"
            description="Gere o primeiro token acima e configure-o na ferramenta que vai consumir a API."
          />
        ) : (
          <div className="overflow-x-auto">
            <Table>
              <THead>
                <tr>
                  <Th>Descrição</Th>
                  <Th>Escopos</Th>
                  <Th>Estado</Th>
                  <Th>Criado em</Th>
                  <Th>Último uso</Th>
                  <Th>Válido até</Th>
                  <Th align="right">
                    <span className="sr-only">Ações</span>
                  </Th>
                </tr>
              </THead>
              <TokenRows items={items} onRevoke={setToRevoke} />
            </Table>
          </div>
        )}
      </Card>
    </div>
  );
}
