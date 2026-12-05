import { useState, type FormEvent } from 'react';
import type { AlertEventType, AlertRule } from '@/types';
import { ALERT_EVENT_TYPES } from '@/types';
import { api } from '@/services/api';
import { useAsync } from '@/hooks/useAsync';
import {
  Button,
  Card,
  EmptyState,
  ErrorState,
  FormErrorBanner,
  FormField,
  Icons,
  Input,
  LoadingSpinner,
  PageHeader,
  Select,
  StatusPill,
  describedBy,
} from '@/components';
import {
  ALERT_EVENT_HINT,
  ALERT_EVENT_LABEL,
  ALERT_THRESHOLD_RANGE,
  alertCondition,
  parseAlertThreshold,
} from '@/lib/alerts';
import { errorMessage, isHttpError } from '@/lib/errors';
import { formatDateTime } from '@/lib/format';
import { notify } from '@/store/uiStore';

const ACTIVE_CLASS =
  'bg-green-50 text-green-700 ring-green-600/20 dark:bg-green-950/60 dark:text-green-300 dark:ring-green-500/30';
const PAUSED_CLASS =
  'bg-slate-100 text-slate-600 ring-slate-500/20 dark:bg-slate-800 dark:text-slate-300 dark:ring-slate-500/30';

interface FormErrors {
  name?: string;
  threshold?: string;
}

/** Códigos da API que apontam para um campo do formulário. */
const FIELD_BY_ERROR_CODE: Record<string, keyof FormErrors> = {
  NOME_OBRIGATORIO: 'name',
  NOME_INVALIDO: 'name',
  LIMIAR_INVALIDO: 'threshold',
};

function NewAlertForm({
  onCreated,
  onCancel,
}: {
  onCreated: (rule: AlertRule) => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState('');
  const [eventType, setEventType] = useState<AlertEventType>('cvss');
  const [threshold, setThreshold] = useState('');
  const [errors, setErrors] = useState<FormErrors>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const range = ALERT_THRESHOLD_RANGE[eventType];

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setSubmitError(null);
    const found: FormErrors = {};
    const trimmed = name.trim();
    if (!trimmed) found.name = 'Informe o nome do alerta.';
    else if (trimmed.length > 80) found.name = 'O nome do alerta deve ter até 80 caracteres.';
    const parsed = parseAlertThreshold(eventType, threshold);
    if (typeof parsed === 'string') found.threshold = parsed;
    setErrors(found);
    if (found.name || found.threshold) return;

    setSaving(true);
    try {
      const rule = await api.createAlertRule({
        name: trimmed,
        eventType,
        threshold: typeof parsed === 'number' ? parsed : null,
      });
      notify.success('Alerta configurado com sucesso. Você será notificado quando a condição for atingida.');
      onCreated(rule);
    } catch (err) {
      const field = isHttpError(err) ? FIELD_BY_ERROR_CODE[err.code] : undefined;
      if (field) setErrors({ [field]: errorMessage(err) });
      else setSubmitError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  const thresholdHint = range
    ? `${ALERT_EVENT_HINT[eventType]} Aceita de ${range.min} a ${range.max}${range.unit === '%' ? '%' : ''}.`
    : ALERT_EVENT_HINT[eventType];

  return (
    <form noValidate onSubmit={onSubmit} aria-busy={saving || undefined} aria-label="Novo alerta">
      <Card
        title="Novo alerta"
        subtitle="Campos marcados com * são obrigatórios."
        footer={
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button type="button" variant="outline" onClick={onCancel} disabled={saving}>
              Cancelar
            </Button>
            <Button type="submit" loading={saving}>
              Salvar Alerta
            </Button>
          </div>
        }
      >
        <div className="space-y-5">
          {submitError && <FormErrorBanner message={submitError} />}
          <div className="grid gap-5 sm:grid-cols-2">
            <FormField label="Nome do alerta" htmlFor="alerta-nome" required error={errors.name}>
              <Input
                id="alerta-nome"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Ex.: Vulnerabilidade crítica"
                autoComplete="off"
                invalid={Boolean(errors.name)}
                aria-describedby={describedBy('alerta-nome', { error: errors.name })}
              />
            </FormField>

            <FormField label="Tipo de evento" htmlFor="alerta-tipo" required>
              <Select
                id="alerta-tipo"
                value={eventType}
                onChange={(e) => {
                  setEventType(e.target.value as AlertEventType);
                  setErrors((prev) => ({ ...prev, threshold: undefined }));
                }}
              >
                {ALERT_EVENT_TYPES.map((type) => (
                  <option key={type} value={type}>
                    {ALERT_EVENT_LABEL[type]}
                  </option>
                ))}
              </Select>
            </FormField>

            {range ? (
              <FormField
                label={`Valor de referência (${range.unit})`}
                htmlFor="alerta-limiar"
                required
                error={errors.threshold}
                hint={thresholdHint}
              >
                <Input
                  id="alerta-limiar"
                  type="number"
                  inputMode="decimal"
                  min={range.min}
                  max={range.max}
                  step={range.step}
                  value={threshold}
                  onChange={(e) => setThreshold(e.target.value)}
                  placeholder={range.unit === '%' ? '30' : '9.0'}
                  invalid={Boolean(errors.threshold)}
                  aria-describedby={describedBy('alerta-limiar', {
                    error: errors.threshold,
                    hint: thresholdHint,
                  })}
                />
              </FormField>
            ) : (
              <p className="self-end text-sm text-slate-500 dark:text-slate-400">
                {thresholdHint} Não usa valor de referência.
              </p>
            )}

            <FormField
              label="Canal de notificação"
              htmlFor="alerta-canal"
              required
              hint="O aviso também aparece no sino do topo."
            >
              <Select
                id="alerta-canal"
                value="email"
                disabled
                aria-describedby={describedBy('alerta-canal', {
                  hint: 'O aviso também aparece no sino do topo.',
                })}
              >
                <option value="email">E-mail</option>
              </Select>
            </FormField>
          </div>
        </div>
      </Card>
    </form>
  );
}

/**
 * Alertas automáticos (W04, US-013): o Administrador ou o Analista configura regras sobre os
 * indicadores de risco e recebe e-mail (agrupado, no máximo um a cada 15 min) e o aviso no sino
 * do topo quando a condição é atingida. Cada pessoa vê só as próprias regras.
 */
export default function AlertsPage() {
  const { data, error, loading, reload, setData } = useAsync(() => api.listAlertRules(), []);
  const [creating, setCreating] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  async function toggle(rule: AlertRule) {
    setBusyId(rule.id);
    try {
      const updated = await api.setAlertRuleActive(rule.id, !rule.active);
      setData((prev) => prev?.map((r) => (r.id === updated.id ? updated : r)) ?? null);
      notify.success(updated.active ? 'Alerta ativado' : 'Alerta pausado');
    } catch (err) {
      notify.error(errorMessage(err));
    } finally {
      setBusyId(null);
    }
  }

  async function remove(rule: AlertRule) {
    if (!window.confirm(`Excluir o alerta “${rule.name}”? Os disparos dele também saem do sino.`)) return;
    setBusyId(rule.id);
    try {
      await api.deleteAlertRule(rule.id);
      setData((prev) => prev?.filter((r) => r.id !== rule.id) ?? null);
      notify.success('Alerta excluído');
    } catch (err) {
      notify.error(errorMessage(err));
    } finally {
      setBusyId(null);
    }
  }

  return (
    <>
      <PageHeader
        title="Alertas"
        description="Configure alertas automáticos sobre os indicadores de risco. Você recebe um e-mail (no máximo um a cada 15 minutos, com os disparos agrupados) e o aviso no sino do topo."
        actions={
          !creating && (
            <Button onClick={() => setCreating(true)}>
              <Icons.PlusIcon size={16} />
              Novo Alerta
            </Button>
          )
        }
      />

      <div className="space-y-6">
        {creating && (
          <NewAlertForm
            onCancel={() => setCreating(false)}
            onCreated={(rule) => {
              setCreating(false);
              setData((prev) => [rule, ...(prev ?? [])]);
            }}
          />
        )}

        <Card title="Seus alertas" flush>
          {loading && !data ? (
            <LoadingSpinner label="Carregando alertas…" />
          ) : error ? (
            <ErrorState message={error.message} onRetry={() => void reload()} compact />
          ) : !data?.length ? (
            <EmptyState
              title="Nenhum alerta configurado"
              description="Crie um alerta para ser avisado sem precisar abrir a plataforma."
              icon={<Icons.BellIcon />}
            />
          ) : (
            <ul className="divide-y divide-slate-200 dark:divide-slate-800" aria-label="Alertas configurados">
              {data.map((rule) => (
                <li
                  key={rule.id}
                  className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium text-ink dark:text-white">{rule.name}</span>
                      <StatusPill
                        label={rule.active ? 'Ativo' : 'Pausado'}
                        colorClass={rule.active ? ACTIVE_CLASS : PAUSED_CLASS}
                        dotClass={rule.active ? 'bg-green-500' : 'bg-slate-400'}
                      />
                    </div>
                    <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
                      {alertCondition(rule)} · E-mail
                    </p>
                    <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                      {rule.firings === 0
                        ? 'Ainda não disparou'
                        : `${rule.firings} disparo(s), o último em ${formatDateTime(rule.lastFiredAt)}`}
                    </p>
                  </div>
                  <div className="flex shrink-0 gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => void toggle(rule)}
                      disabled={busyId === rule.id}
                    >
                      {rule.active ? 'Pausar' : 'Ativar'}
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => void remove(rule)}
                      disabled={busyId === rule.id}
                      aria-label={`Excluir o alerta ${rule.name}`}
                    >
                      <Icons.TrashIcon size={16} />
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </>
  );
}
