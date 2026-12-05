import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import CampaignDetailPage from '@/pages/Campaigns/CampaignDetailPage';
import { HttpError } from '@/lib/errors';
import { mockApi, resetMockState, configureMocks } from '@/mocks/api';
import { MOCK_CREDENTIALS } from '@/mocks/data';
import { tokenStorage, userStorage } from '@/lib/storage';
import type { CampaignReport } from '@/types';

// W05: cartão de agendamento no detalhe da campanha (remarcar, cancelar, atraso, motivo).
// A `camp-005` do seed é uma campanha agendada que ainda espera o disparo.

async function entrarComoAnalista() {
  const cred = MOCK_CREDENTIALS.find((c) => c.email === 'analista@empresa.com')!;
  const resposta = await mockApi.login({ email: cred.email, password: cred.password });
  tokenStorage.set(resposta.token);
  userStorage.set(resposta.user);
}

function renderizar(id = 'camp-005') {
  return render(
    <MemoryRouter initialEntries={[`/campaigns/${id}`]}>
      <Routes>
        <Route path="/campaigns/:id" element={<CampaignDetailPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(async () => {
  resetMockState();
  configureMocks({ latencyMs: [0, 0], failureRate: 0 });
  await entrarComoAnalista();
});

afterEach(() => {
  vi.restoreAllMocks();
  tokenStorage.clear();
  userStorage.clear();
});

describe('agendamento no detalhe da campanha (W05)', () => {
  it('remarca para uma data futura', async () => {
    const remarcar = vi.spyOn(mockApi, 'updateScheduledCampaign');
    renderizar();
    const cartao = await screen.findByTestId('agendamento-campanha');
    fireEvent.change(within(cartao).getByLabelText('Remarcar para'), {
      target: { value: '2099-01-02T09:00' },
    });
    fireEvent.click(within(cartao).getByRole('button', { name: 'Salvar nova data' }));
    await waitFor(() => expect(remarcar).toHaveBeenCalledTimes(1));
    expect(remarcar.mock.calls[0]).toEqual([
      'camp-005',
      { scheduledAt: new Date('2099-01-02T09:00').toISOString() },
    ]);
  });

  it('data no passado nem chega ao servidor', async () => {
    const remarcar = vi.spyOn(mockApi, 'updateScheduledCampaign');
    renderizar();
    const cartao = await screen.findByTestId('agendamento-campanha');
    fireEvent.change(within(cartao).getByLabelText('Remarcar para'), {
      target: { value: '2020-01-01T09:00' },
    });
    fireEvent.click(within(cartao).getByRole('button', { name: 'Salvar nova data' }));
    expect(await within(cartao).findByRole('alert')).toHaveTextContent('data e hora futuras');
    expect(remarcar).not.toHaveBeenCalled();
  });

  it('cancelar pede confirmação; confirmado, a campanha aparece cancelada e sem ações', async () => {
    renderizar();
    const cartao = await screen.findByTestId('agendamento-campanha');
    fireEvent.click(within(cartao).getByRole('button', { name: 'Cancelar campanha' }));
    const confirmacao = within(cartao).getByRole('alertdialog');
    fireEvent.click(within(confirmacao).getByRole('button', { name: 'Confirmar cancelamento' }));
    expect(await screen.findByTestId('cancelamento-campanha')).toHaveTextContent('cancelada manualmente');
    expect(screen.queryByRole('button', { name: 'Cancelar campanha' })).not.toBeInTheDocument();
  });

  it('409 do servidor (o disparo ganhou a corrida) aparece e recarrega o estado', async () => {
    vi.spyOn(mockApi, 'cancelScheduledCampaign').mockRejectedValue(
      new HttpError(409, 'CAMPANHA_JA_DISPARADA', 'Campanha já disparada: não pode mais ser alterada'),
    );
    const ler = vi.spyOn(mockApi, 'getCampaignReport');
    renderizar();
    const cartao = await screen.findByTestId('agendamento-campanha');
    fireEvent.click(within(cartao).getByRole('button', { name: 'Cancelar campanha' }));
    fireEvent.click(within(cartao).getByRole('button', { name: 'Confirmar cancelamento' }));
    expect(await screen.findByText(/Campanha já disparada/)).toBeInTheDocument();
    await waitFor(() => expect(ler.mock.calls.length).toBeGreaterThan(1));
  });

  it('disparada com atraso mostra o atraso; sem atraso relevante, não', async () => {
    const original = mockApi.getCampaignReport.bind(mockApi);
    const comDisparo =
      (delaySeconds: number) =>
      async (id: string): Promise<CampaignReport> => {
        const r = await original(id);
        return {
          ...r,
          campaign: {
            ...r.campaign,
            status: 'active',
            schedule: {
              at: '2026-12-10T12:00:00.000Z',
              dispatchedAt: '2026-12-10T14:05:00.000Z',
              delaySeconds,
              cancelledAt: null,
              cancelReason: null,
              pending: false,
            },
          },
        };
      };
    vi.spyOn(mockApi, 'getCampaignReport').mockImplementation(comDisparo(7500));
    const { unmount } = renderizar();
    expect(await screen.findByTestId('disparo-campanha')).toHaveTextContent('atraso de 2 h 5 min');
    expect(screen.queryByRole('button', { name: 'Cancelar campanha' })).not.toBeInTheDocument();
    unmount();

    vi.spyOn(mockApi, 'getCampaignReport').mockImplementation(comDisparo(20));
    renderizar();
    expect(await screen.findByTestId('disparo-campanha')).not.toHaveTextContent('atraso');
  });

  it('campanha enviada na criação não tem cartão de agendamento', async () => {
    renderizar('camp-001');
    await screen.findByText('Funil da campanha');
    expect(screen.queryByTestId('agendamento-campanha')).not.toBeInTheDocument();
  });
});
