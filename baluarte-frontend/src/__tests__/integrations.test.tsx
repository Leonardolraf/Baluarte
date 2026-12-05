import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthUser, RBACRole } from '@/types';
import { AuthProvider } from '@/contexts/AuthContext';
import { ProtectedRoute } from '@/components';
import { navGroupsForRole } from '@/components/Sidebar/navigation';
import { buildMockToken } from '@/lib/jwt';
import { ROUTE_ROLES } from '@/lib/roles';
import { tokenStorage, userStorage } from '@/lib/storage';
import { API_TOKEN_REVOKED_MESSAGE, API_TOKEN_SAVE_WARNING } from '@/lib/apiTokens';
import { auditActionLabel } from '@/lib/audit';
import { mockApi, resetMockState } from '@/mocks/api';
import { MOCK_USERS } from '@/mocks/data';
import { HttpError } from '@/lib/errors';
import { notify } from '@/store/uiStore';
import IntegrationsPage from '@/pages/Integrations/IntegrationsPage';

// W03 (US-014) — tela "Integrações": o Administrador gera tokens da API externa (o token aparece
// uma vez, num modal com cópia e o aviso do DRS), vê a lista e revoga com confirmação.

function session(role: RBACRole) {
  const found = MOCK_USERS.find((u) => u.role === role && u.status !== 'inactive')!;
  const user: AuthUser = { id: found.id, name: found.name, email: found.email, role: found.role };
  const token = buildMockToken({ sub: user.id, email: user.email, name: user.name, role: user.role });
  tokenStorage.set(token);
  userStorage.set(user);
  return { status: 'authenticated' as const, token, user };
}

function renderAt(role: RBACRole = 'admin') {
  return render(
    <MemoryRouter initialEntries={['/integrations']}>
      <AuthProvider initialSession={session(role)} revalidateOnMount={false}>
        <Routes>
          <Route element={<ProtectedRoute roles={ROUTE_ROLES.integrations} />}>
            <Route path="/integrations" element={<IntegrationsPage />} />
          </Route>
          <Route path="/403" element={<p>Acesso negado</p>} />
          <Route path="/dashboard" element={<p>Painel</p>} />
        </Routes>
      </AuthProvider>
    </MemoryRouter>,
  );
}

async function gerar(user: ReturnType<typeof userEvent.setup>, descricao: string, escopos: string[]) {
  await user.type(screen.getByLabelText(/Descrição/), descricao);
  for (const e of escopos) await user.click(screen.getByRole('checkbox', { name: new RegExp(e) }));
  await user.click(screen.getByRole('button', { name: 'Gerar Token de API' }));
}

beforeEach(() => resetMockState());
afterEach(() => vi.restoreAllMocks());

describe('tela Integrações (W03)', () => {
  it('só o Administrador vê o item no menu e abre a tela', () => {
    const itens = (r: RBACRole) => navGroupsForRole(r).flatMap((g) => g.items.map((i) => i.to));
    expect(itens('admin')).toContain('/integrations');
    expect(itens('analyst')).not.toContain('/integrations');
    expect(itens('collaborator')).not.toContain('/integrations');
  });

  it('Analista é barrado na rota', async () => {
    renderAt('analyst');
    expect(await screen.findByText(/Acesso negado|Painel/)).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Integrações' })).not.toBeInTheDocument();
  });

  it('gera o token: modal com o token, a cópia e o aviso; a lista mostra só o final', async () => {
    const user = userEvent.setup();
    renderAt();
    expect(await screen.findByText('Nenhum token gerado')).toBeInTheDocument();
    await gerar(user, 'Integração SIEM', ['Vulnerabilidades', 'Dashboard']);

    const dialog = await screen.findByRole('dialog', { name: 'Token de API gerado' });
    expect(within(dialog).getByText(API_TOKEN_SAVE_WARNING)).toBeInTheDocument();
    const valor = within(dialog).getByTestId('api-token-value') as HTMLInputElement;
    expect(valor.value).toMatch(/^blt_api_[\w-]+\.[\w-]+\.[\w-]+$/);
    expect(within(dialog).getByRole('button', { name: 'Copiar token' })).toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: 'Já salvei o token' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    const row = await screen.findByTestId('api-token-row');
    expect(within(row).getByText('Integração SIEM')).toBeInTheDocument();
    expect(within(row).getByText(`…${valor.value.slice(-8)}`)).toBeInTheDocument();
    expect(within(row).getByText('Vulnerabilidades, Dashboard')).toBeInTheDocument();
    expect(within(row).getByText('Nunca usado')).toBeInTheDocument();
    expect(within(row).getByText('Ativo')).toBeInTheDocument();
    expect(document.body.textContent).not.toContain(valor.value);
  });

  it('validação local: descrição e ao menos um escopo, sem chamar a API', async () => {
    const user = userEvent.setup();
    const spy = vi.spyOn(mockApi, 'createApiToken');
    renderAt();
    await screen.findByText('Nenhum token gerado');
    await user.click(screen.getByRole('button', { name: 'Gerar Token de API' }));
    expect(screen.getByText('Informe a descrição da integração.')).toBeInTheDocument();
    expect(screen.getByText('Escolha ao menos um escopo.')).toBeInTheDocument();
    expect(spy).not.toHaveBeenCalled();
  });

  it('erro da API no campo certo (409 vai para o banner)', async () => {
    const user = userEvent.setup();
    vi.spyOn(mockApi, 'createApiToken').mockRejectedValueOnce(
      new HttpError(409, 'LIMITE_TOKENS_ATIVOS', 'Limite de 20 tokens ativos atingido'),
    );
    renderAt();
    await screen.findByText('Nenhum token gerado');
    await gerar(user, 'Planilha', ['Ativos']);
    expect(await screen.findByText('Limite de 20 tokens ativos atingido')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('revoga com confirmação no modal: cancelar não revoga; confirmar mostra a mensagem do DRS', async () => {
    const user = userEvent.setup();
    const sucesso = vi.spyOn(notify, 'success');
    renderAt();
    await screen.findByText('Nenhum token gerado');
    await gerar(user, 'Para revogar', ['Ativos']);
    await user.click(await screen.findByRole('button', { name: 'Já salvei o token' }));

    const row = await screen.findByTestId('api-token-row');
    await user.click(within(row).getByRole('button', { name: 'Revogar o token Para revogar' }));
    let confirm = await screen.findByRole('dialog', { name: /Revogar o token/ });
    await user.click(within(confirm).getByRole('button', { name: 'Cancelar' }));
    expect(within(await screen.findByTestId('api-token-row')).getByText('Ativo')).toBeInTheDocument();

    await user.click(within(row).getByRole('button', { name: 'Revogar o token Para revogar' }));
    confirm = await screen.findByRole('dialog', { name: /Revogar o token/ });
    await user.click(within(confirm).getByRole('button', { name: 'Revogar' }));
    await vi.waitFor(() => expect(sucesso).toHaveBeenCalledWith(API_TOKEN_REVOKED_MESSAGE));
    expect(
      await within(await screen.findByTestId('api-token-row')).findByText('Revogado'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Revogar o token/ })).not.toBeInTheDocument();
  });

  it('rótulos das ações novas na auditoria', () => {
    expect(auditActionLabel('CRIAR_TOKEN_API')).toBe('Token da API externa gerado');
    expect(auditActionLabel('USAR_TOKEN_API')).toBe('Acesso pela API externa');
    expect(auditActionLabel('TOKEN_API_RECUSADO')).toBe('Token da API externa recusado');
    expect(auditActionLabel('REVOGAR_TOKEN_API')).toBe('Token da API externa revogado');
  });
});
