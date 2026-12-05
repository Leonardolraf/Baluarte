import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthUser, RBACRole } from '@/types';
import { AuthProvider } from '@/contexts/AuthContext';
import { ProtectedRoute } from '@/components';
import { AlertBell } from '@/components/Layout/AlertBell';
import { navGroupsForRole } from '@/components/Sidebar/navigation';
import { buildMockToken } from '@/lib/jwt';
import { ROUTE_ROLES } from '@/lib/roles';
import { tokenStorage, userStorage } from '@/lib/storage';
import { ALERT_THRESHOLD_MESSAGE, alertCondition, parseAlertThreshold } from '@/lib/alerts';
import { auditActionLabel } from '@/lib/audit';
import { mockApi, resetMockState } from '@/mocks/api';
import { MOCK_USERS } from '@/mocks/data';
import { toAlertFiringList, toAlertRule, fromAlertRuleInput } from '@/services/adapters';
import { notify } from '@/store/uiStore';
import AlertsPage from '@/pages/Alerts/AlertsPage';

// W04 (US-013) — tela "Alertas" e o sino do topo: criação com validação inline do limiar
// (mensagem do DRS), badge "Ativo", pausar/excluir, e o sino com os disparos não lidos.

function session(role: RBACRole) {
  const found = MOCK_USERS.find((u) => u.role === role && u.status !== 'inactive')!;
  const user: AuthUser = { id: found.id, name: found.name, email: found.email, role: found.role };
  const token = buildMockToken({ sub: user.id, email: user.email, name: user.name, role: user.role });
  tokenStorage.set(token);
  userStorage.set(user);
  return { status: 'authenticated' as const, token, user };
}

function renderAt(role: RBACRole = 'analyst') {
  return render(
    <MemoryRouter initialEntries={['/alerts']}>
      <AuthProvider initialSession={session(role)} revalidateOnMount={false}>
        <Routes>
          <Route element={<ProtectedRoute roles={ROUTE_ROLES.alerts} />}>
            <Route path="/alerts" element={<AlertsPage />} />
          </Route>
          <Route path="/403" element={<p>Acesso negado</p>} />
          <Route path="/dashboard" element={<p>Painel</p>} />
        </Routes>
      </AuthProvider>
    </MemoryRouter>,
  );
}

beforeEach(() => resetMockState());
afterEach(() => vi.restoreAllMocks());

describe('tela Alertas (W04, US-013)', () => {
  it('Administrador e Analista veem o item no menu; Colaborador não', () => {
    const itens = (r: RBACRole) => navGroupsForRole(r).flatMap((g) => g.items.map((i) => i.to));
    expect(itens('admin')).toContain('/alerts');
    expect(itens('analyst')).toContain('/alerts');
    expect(itens('collaborator')).not.toContain('/alerts');
  });

  it('Colaborador é barrado na rota', async () => {
    renderAt('collaborator');
    expect(await screen.findByText(/Acesso negado|Painel/)).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Alertas' })).not.toBeInTheDocument();
  });

  it('limiar vazio ou fora da faixa não salva e destaca o campo com a mensagem do DRS', async () => {
    const user = userEvent.setup();
    const criar = vi.spyOn(mockApi, 'createAlertRule');
    renderAt();
    expect(await screen.findByText('Nenhum alerta configurado')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Novo Alerta/ }));
    await user.type(screen.getByLabelText(/Nome do alerta/), 'Crítico');
    await user.click(screen.getByRole('button', { name: 'Salvar Alerta' }));
    const campo = screen.getByLabelText(/Valor de referência/);
    expect(campo).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText(ALERT_THRESHOLD_MESSAGE)).toBeInTheDocument();
    await user.type(campo, '11');
    await user.click(screen.getByRole('button', { name: 'Salvar Alerta' }));
    expect(screen.getByText(ALERT_THRESHOLD_MESSAGE)).toBeInTheDocument();
    expect(criar).not.toHaveBeenCalled();
  });

  it('salva, mostra a mensagem do DRS e a regra entra na lista com o badge Ativo', async () => {
    const user = userEvent.setup();
    const sucesso = vi.spyOn(notify, 'success');
    renderAt();
    await screen.findByText('Nenhum alerta configurado');
    await user.click(screen.getByRole('button', { name: /Novo Alerta/ }));
    await user.type(screen.getByLabelText(/Nome do alerta/), 'Crítico no portal');
    await user.type(screen.getByLabelText(/Valor de referência/), '9');
    await user.click(screen.getByRole('button', { name: 'Salvar Alerta' }));

    const lista = await screen.findByRole('list', { name: 'Alertas configurados' });
    const item = within(lista).getByText('Crítico no portal').closest('li')!;
    expect(within(item).getByText('Ativo')).toBeInTheDocument();
    expect(within(item).getByText(/CVSS ≥ 9\.0 · E-mail/)).toBeInTheDocument();
    expect(sucesso).toHaveBeenCalledWith(
      'Alerta configurado com sucesso. Você será notificado quando a condição for atingida.',
    );
  });

  it('tipo sem limiar não pede valor de referência', async () => {
    const user = userEvent.setup();
    renderAt();
    await screen.findByText('Nenhum alerta configurado');
    await user.click(screen.getByRole('button', { name: /Novo Alerta/ }));
    await user.selectOptions(screen.getByLabelText(/Tipo de evento/), 'stationOffline');
    expect(screen.queryByLabelText(/Valor de referência/)).not.toBeInTheDocument();
    await user.type(screen.getByLabelText(/Nome do alerta/), 'Estação caiu');
    await user.click(screen.getByRole('button', { name: 'Salvar Alerta' }));
    expect(await screen.findByText('Estação offline · E-mail')).toBeInTheDocument();
  });

  it('pausa e exclui (com confirmação)', async () => {
    const user = userEvent.setup();
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    renderAt('admin'); // o admin do mock já tem "Vulnerabilidade crítica"
    const nome = await screen.findByText('Vulnerabilidade crítica');
    const item = nome.closest('li')!;
    await user.click(within(item).getByRole('button', { name: 'Pausar' }));
    expect(await within(item).findByText('Pausado')).toBeInTheDocument();
    await user.click(within(item).getByRole('button', { name: 'Excluir o alerta Vulnerabilidade crítica' }));
    expect(await screen.findByText('Nenhum alerta configurado')).toBeInTheDocument();
  });
});

describe('sino de alertas (W04)', () => {
  function renderBell(role: RBACRole) {
    return render(
      <MemoryRouter>
        <AuthProvider initialSession={session(role)} revalidateOnMount={false}>
          <AlertBell />
        </AuthProvider>
      </MemoryRouter>,
    );
  }

  it('mostra os não lidos; abrir lista "Alerta disparado: [nome]" e zera o contador', async () => {
    const user = userEvent.setup();
    const marcar = vi.spyOn(mockApi, 'markAlertFiringsRead');
    renderBell('admin');
    const sino = await screen.findByRole('button', { name: 'Alertas: 1 não lido' });
    await user.click(sino);
    const painel = screen.getByRole('region', { name: 'Alertas disparados' });
    const link = within(painel).getByRole('link', {
      name: /Alerta disparado: Vulnerabilidade crítica\. Clique para ver detalhes\./,
    });
    expect(link).toHaveAttribute('href', '/vulnerabilities/vuln-001');
    await waitFor(() => expect(marcar).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Alertas' })).toBeInTheDocument());
  });

  it('sem disparos: painel vazio e sem contador', async () => {
    const user = userEvent.setup();
    renderBell('analyst');
    const sino = await screen.findByRole('button', { name: 'Alertas' });
    await user.click(sino);
    expect(screen.getByText('Nenhum alerta disparado.')).toBeInTheDocument();
  });
});

describe('alertas: regras de exibição e adapters', () => {
  it('parseAlertThreshold segue a faixa do servidor', () => {
    expect(parseAlertThreshold('cvss', '9,05')).toBe(9.1);
    expect(parseAlertThreshold('cvss', '')).toBe(ALERT_THRESHOLD_MESSAGE);
    expect(parseAlertThreshold('cvss', '0')).toBe(ALERT_THRESHOLD_MESSAGE);
    expect(parseAlertThreshold('clickRate', '100')).toBe(100);
    expect(parseAlertThreshold('clickRate', '101')).toBe(ALERT_THRESHOLD_MESSAGE);
    expect(parseAlertThreshold('maliciousFile', 'qualquer')).toBeNull();
    expect(alertCondition({ eventType: 'clickRate', threshold: 30 })).toBe('Taxa de clique ≥ 30%');
  });

  it('adapters traduzem o envelope da API', () => {
    expect(fromAlertRuleInput({ name: 'X', eventType: 'clickRate', threshold: 30 })).toEqual({
      nome: 'X',
      tipoEvento: 'TAXA_CLIQUE',
      limiar: 30,
      canal: 'EMAIL',
    });
    const regra = toAlertRule({
      id: 'a',
      nome: 'X',
      tipoEvento: 'ESTACAO_OFFLINE',
      limiar: null,
      canal: 'EMAIL',
      ativo: false,
      criadoEm: '2026-12-04T10:00:00.000Z',
      disparos: 2,
      ultimoDisparoEm: '2026-12-04T11:00:00.000Z',
    });
    expect(regra).toMatchObject({ eventType: 'stationOffline', active: false, firings: 2, channel: 'email' });
    const lista = toAlertFiringList(
      [
        {
          id: 'd',
          regraId: 'a',
          nomeAlerta: 'X',
          tipoEvento: 'ARQUIVO_MALICIOSO',
          titulo: 'Arquivo malicioso detectado: EICAR',
          link: '/files',
          criadoEm: '2026-12-04T11:00:00.000Z',
          lido: false,
          envio: 'DISPENSADO',
        },
      ],
      { naoLidos: 1 },
    );
    expect(lista.unread).toBe(1);
    expect(lista.items[0]).toMatchObject({ eventType: 'maliciousFile', delivery: 'skipped', read: false });
  });

  it('ações de alerta têm rótulo na auditoria', () => {
    expect(auditActionLabel('CRIAR_ALERTA')).toBe('Alerta criado');
    expect(auditActionLabel('LER_ALERTAS')).toBe('Alertas marcados como lidos');
  });
});
