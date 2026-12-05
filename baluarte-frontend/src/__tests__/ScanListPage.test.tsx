import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthUser } from '@/types';
import { AuthProvider } from '@/contexts/AuthContext';
import { buildMockToken } from '@/lib/jwt';
import { tokenStorage, userStorage } from '@/lib/storage';
import { configureMocks, mockApi, resetMockState } from '@/mocks/api';
import { MOCK_USERS } from '@/mocks/data';
import ScanListPage, { SCAN_POLL_MS } from '@/pages/Scans/ScanListPage';

function renderAsAnalyst() {
  const found = MOCK_USERS.find((u) => u.id === 'u-001')!;
  const user: AuthUser = { id: found.id, name: found.name, email: found.email, role: found.role };
  const token = buildMockToken({ sub: user.id, email: user.email, name: user.name, role: user.role });
  tokenStorage.set(token);
  userStorage.set(user);
  return render(
    <MemoryRouter initialEntries={['/scans']}>
      <AuthProvider initialSession={{ status: 'authenticated', token, user }} revalidateOnMount={false}>
        <ScanListPage />
      </AuthProvider>
    </MemoryRouter>,
  );
}

function rowOf(assetName: string): HTMLElement {
  const cell = screen.getAllByText(assetName).find((el) => el.closest('tr'));
  return cell!.closest('tr')!;
}

beforeEach(() => {
  resetMockState();
  configureMocks({ latencyMs: [0, 0], failureRate: 0 });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('ScanListPage (B21 + B26)', () => {
  it('inicia a varredura e acompanha o status sozinha até concluir', async () => {
    // Só o relógio e o intervalo são falsos; a latência simulada do mock segue real (0 ms nos testes).
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    vi.setSystemTime(new Date('2026-10-07T12:00:00Z'));
    const user = userEvent.setup();
    renderAsAnalyst();

    expect(await screen.findByText('Histórico')).toBeInTheDocument();
    const select = await screen.findByLabelText('Ativo');
    await screen.findByRole('option', { name: /srv-web-01/ });
    await user.selectOptions(select, screen.getByRole('option', { name: /srv-web-01/ }));
    await user.click(screen.getByRole('button', { name: /Iniciar varredura/ }));

    // A primeira linha de srv-web-01 é a nova (mais recente primeiro).
    await within(rowOf('srv-web-01')).findByText('Em fila');
    expect(screen.getByText(/Atualizando automaticamente/)).toBeInTheDocument();
    // O mesmo ativo não pode ser escolhido de novo enquanto a varredura corre.
    expect(screen.getByRole('option', { name: /srv-web-01.*em andamento/ })).toBeDisabled();

    vi.setSystemTime(new Date('2026-10-07T12:00:06Z'));
    await act(async () => {
      vi.advanceTimersByTime(SCAN_POLL_MS);
    });
    await within(rowOf('srv-web-01')).findByText('Em andamento');

    vi.setSystemTime(new Date('2026-10-07T12:00:21Z'));
    await act(async () => {
      vi.advanceTimersByTime(SCAN_POLL_MS);
    });
    const row = rowOf('srv-web-01');
    await within(row).findByText('Concluída');
    expect(within(row).getByText('20 s')).toBeInTheDocument();
    expect(within(row).getByRole('link')).toHaveAttribute(
      'href',
      expect.stringContaining('/vulnerabilities?q='),
    );
  });

  it('mostra progresso, etapa e tempo estimado, consulta só as varreduras em curso e avisa a conclusão (B26)', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    vi.setSystemTime(new Date('2026-10-07T12:00:00Z'));
    const getScan = vi.spyOn(mockApi, 'getScan');
    const listScans = vi.spyOn(mockApi, 'listScans');
    const user = userEvent.setup();
    renderAsAnalyst();

    expect(await screen.findByText('Histórico')).toBeInTheDocument();
    await screen.findByRole('option', { name: /portal-cliente/ });
    await user.selectOptions(
      screen.getByLabelText('Ativo'),
      screen.getByRole('option', { name: /portal-cliente/ }),
    );
    await user.click(screen.getByRole('button', { name: /Iniciar varredura/ }));

    const bar = await within(rowOf('portal-cliente')).findByRole('progressbar', {
      name: 'Progresso da varredura de portal-cliente',
    });
    expect(bar).toHaveAttribute('aria-valuenow', '0');
    expect(bar).toHaveAttribute('aria-valuemin', '0');
    expect(bar).toHaveAttribute('aria-valuemax', '100');
    expect(bar).toHaveAttribute('aria-valuetext', '0%, Na fila');
    expect(within(rowOf('portal-cliente')).getByText('Na fila')).toBeInTheDocument();
    expect(within(rowOf('portal-cliente')).getByText('≈ 20 s')).toBeInTheDocument();
    const listCallsBefore = listScans.mock.calls.length;

    // Meio do andamento: 50%, terceira etapa, ≈ 8 s para concluir. O relógio falso também anda
    // com advanceTimersByTime: 09,5 s + o intervalo de 3 s = 12,5 s depois do início.
    vi.setSystemTime(new Date('2026-10-07T12:00:09.500Z'));
    await act(async () => {
      vi.advanceTimersByTime(SCAN_POLL_MS);
    });
    await within(rowOf('portal-cliente')).findByText('Testando autenticação');
    expect(within(rowOf('portal-cliente')).getByRole('progressbar')).toHaveAttribute('aria-valuenow', '50');
    expect(within(rowOf('portal-cliente')).getByText('50%')).toBeInTheDocument();
    expect(within(rowOf('portal-cliente')).getByText('≈ 8 s')).toBeInTheDocument();
    // A consulta automática pede só as varreduras em curso (a nova e a longa do seed), não a lista.
    const polledIds = new Set(getScan.mock.calls.map(([id]) => id));
    expect(polledIds.has('scan-005')).toBe(true);
    expect(polledIds.size).toBe(2);
    expect(listScans.mock.calls.length).toBe(listCallsBefore);

    vi.setSystemTime(new Date('2026-10-07T12:00:21Z'));
    await act(async () => {
      vi.advanceTimersByTime(SCAN_POLL_MS);
    });
    const notices = screen.getByTestId('scan-completed-notices');
    expect(notices).toHaveAttribute('role', 'status');
    await within(notices).findByText(/concluída/);
    expect(notices).toHaveTextContent(/Varredura de portal-cliente concluída: \d+ achados\./);
    expect(within(notices).getByRole('link', { name: /Ver achados/ })).toHaveAttribute(
      'href',
      `/vulnerabilities?q=${encodeURIComponent('portal.empresa.com')}`,
    );
    const row = rowOf('portal-cliente');
    expect(within(row).queryByRole('progressbar')).not.toBeInTheDocument();
    expect(within(row).getByText('100%')).toBeInTheDocument();
    expect(within(row).getByText('Concluída')).toBeInTheDocument();
  });

  it('falha pontual na consulta de uma varredura mantém a linha e a próxima rodada atualiza', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    vi.setSystemTime(new Date('2026-10-07T12:00:00Z'));
    const user = userEvent.setup();
    renderAsAnalyst();
    await screen.findByRole('option', { name: /api-pagamentos/ });
    await user.selectOptions(
      screen.getByLabelText('Ativo'),
      screen.getByRole('option', { name: /api-pagamentos/ }),
    );
    await user.click(screen.getByRole('button', { name: /Iniciar varredura/ }));
    await within(rowOf('api-pagamentos')).findByText('Na fila');

    const getScan = vi.spyOn(mockApi, 'getScan').mockRejectedValue(new Error('rede'));
    // 02 s + 3 s do intervalo = 5 s (a consulta falha); mais 3 s = 8 s, primeira etapa.
    vi.setSystemTime(new Date('2026-10-07T12:00:02Z'));
    await act(async () => {
      vi.advanceTimersByTime(SCAN_POLL_MS);
    });
    expect(getScan).toHaveBeenCalled();
    expect(within(rowOf('api-pagamentos')).getByText('Na fila')).toBeInTheDocument();

    getScan.mockRestore();
    await act(async () => {
      vi.advanceTimersByTime(SCAN_POLL_MS);
    });
    await within(rowOf('api-pagamentos')).findByText('Mapeando superfície');
  });

  it('não oferece ativo com varredura em andamento e pede o ativo antes de iniciar', async () => {
    const user = userEvent.setup();
    renderAsAnalyst();
    // db-central (asset-005) já tem varredura "Em andamento" no seed: a opção vem desabilitada.
    const option = await screen.findByRole('option', { name: /db-central.*em andamento/ });
    expect(option).toBeDisabled();
    await user.click(screen.getByRole('button', { name: /Iniciar varredura/ }));
    expect(await screen.findByTestId('form-error')).toHaveTextContent('Selecione o ativo');
  });
});

describe('ScanListPage — varredura real (W01)', () => {
  it('sem modo real no servidor, nem oferece a opção (mock = desligado)', async () => {
    renderAsAnalyst();
    await screen.findByText('Histórico');
    await screen.findByRole('option', { name: /srv-web-01/ });
    expect(screen.queryByLabelText(/Varredura real/)).not.toBeInTheDocument();
    expect(screen.getByText(/A execução é simulada no servidor/)).toBeInTheDocument();
  });

  it('oferece a real só para host autorizado e pede ao servidor com o modo', async () => {
    vi.spyOn(mockApi, 'getScanConfig').mockResolvedValue({
      realMode: true,
      tools: ['zap', 'nuclei'],
      authorizedHosts: ['srv-web-01.empresa.com'],
    });
    const startScan = vi.spyOn(mockApi, 'startScan');
    const user = userEvent.setup();
    renderAsAnalyst();
    const select = await screen.findByLabelText('Ativo');
    await screen.findByRole('option', { name: /vpn/ });

    // Host fora da lista: a opção existe, mas desabilitada, e explica por quê.
    await user.selectOptions(select, screen.getByRole('option', { name: /vpn/ }));
    const real = await screen.findByLabelText(/Varredura real/);
    expect(real).toBeDisabled();
    expect(screen.getByText(/não está entre os alvos autorizados/)).toBeInTheDocument();

    await user.selectOptions(select, screen.getByRole('option', { name: /srv-web-01/ }));
    expect(real).toBeEnabled();
    await user.click(real);
    await user.click(screen.getByRole('button', { name: /Iniciar varredura/ }));
    // O servidor simulado mantém o modo real desligado: o pedido vai com 'real' e a recusa aparece.
    expect(startScan).toHaveBeenCalledWith(expect.any(String), 'real');
    expect(await screen.findByTestId('form-error')).toHaveTextContent('Varredura real desligada');
  });

  it('varredura real que falhou mostra o motivo, nunca "concluída"', async () => {
    const falhou = {
      id: 'scan-real-1',
      assetId: 'asset-001',
      assetName: 'juice-shop',
      assetHost: 'juice-shop.baluarte.test',
      status: 'failed' as const,
      scanner: 'OWASP ZAP + Nuclei',
      startedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
      durationSec: 30,
      findingsCount: 0,
      findingsBySeverity: { critical: 0, high: 0, medium: 0, low: 0, info: 0 },
      progress: 60,
      stage: 'Falhou',
      estimatedCompletionAt: null,
      mode: 'real' as const,
      error:
        'Nuclei terminou em 22% dos testes (alvo instável ou fora do ar): varredura incompleta, nada foi registrado',
    };
    vi.spyOn(mockApi, 'listScans').mockResolvedValue([falhou]);
    renderAsAnalyst();
    await screen.findByText('juice-shop');
    const row = rowOf('juice-shop');
    expect(await within(row).findByText('Falhou')).toBeInTheDocument();
    expect(within(row).getByText('Real · OWASP ZAP + Nuclei')).toBeInTheDocument();
    expect(within(row).getByTestId('scan-error')).toHaveTextContent('22% dos testes');
  });
});

describe('ScanListPage: cancelar e repetir (W09)', () => {
  it('cancela a varredura em curso depois da confirmação e libera o ativo', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    const user = userEvent.setup();
    renderAsAnalyst();
    // db-central (scan-005) está em andamento no seed.
    await screen.findByRole('option', { name: /db-central.*em andamento/ });
    await user.click(
      within(rowOf('db-central')).getByRole('button', { name: 'Cancelar a varredura de db-central' }),
    );

    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('Nenhum achado será gerado'));
    const row = rowOf('db-central');
    await within(row).findByText('Cancelada');
    expect(within(row).queryByRole('progressbar')).not.toBeInTheDocument();
    expect(within(row).getByRole('button', { name: 'Repetir a varredura de db-central' })).toBeEnabled();
    expect(screen.getByTestId('scan-action-notice')).toHaveTextContent(
      'Varredura de db-central cancelada. O ativo já pode receber uma nova varredura.',
    );
    // O ativo volta a ser oferecido para nova varredura.
    expect(screen.getByRole('option', { name: /^db-central/ })).toBeEnabled();
    expect(screen.queryByRole('option', { name: /db-central.*em andamento/ })).not.toBeInTheDocument();
  });

  it('não cancela se a confirmação for recusada', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(false);
    const cancelScan = vi.spyOn(mockApi, 'cancelScan');
    const user = userEvent.setup();
    renderAsAnalyst();
    await screen.findByRole('option', { name: /db-central.*em andamento/ });
    await user.click(within(rowOf('db-central')).getByRole('button', { name: /Cancelar a varredura/ }));
    expect(cancelScan).not.toHaveBeenCalled();
    expect(within(rowOf('db-central')).getByText('Em andamento')).toBeInTheDocument();
  });

  it('repete a concluída: nova varredura em fila e o Repetir do mesmo ativo fica bloqueado enquanto ela corre', async () => {
    const user = userEvent.setup();
    renderAsAnalyst();
    await screen.findByText('Histórico');
    // Só a varredura em curso tem Cancelar; as encerradas têm Repetir.
    expect(screen.getAllByRole('button', { name: /^Cancelar a varredura/ })).toHaveLength(1);
    await user.click(
      within(rowOf('srv-web-01')).getByRole('button', { name: 'Repetir a varredura de srv-web-01' }),
    );

    expect(await screen.findByTestId('scan-action-notice')).toHaveTextContent(
      'Nova varredura de srv-web-01 enfileirada.',
    );
    const rows = screen
      .getAllByText('srv-web-01')
      .map((el) => el.closest('tr'))
      .filter(Boolean) as HTMLElement[];
    expect(rows).toHaveLength(2);
    // A mais recente (a nova) vem primeiro, em fila e com Cancelar.
    expect(within(rows[0]!).getByText('Em fila')).toBeInTheDocument();
    expect(within(rows[0]!).getByRole('button', { name: /Cancelar a varredura/ })).toBeInTheDocument();
    const repeat = within(rows[1]!).getByRole('button', { name: /Repetir a varredura/ });
    expect(repeat).toBeDisabled();
    expect(repeat).toHaveAttribute('title', 'Já existe uma varredura em andamento para este ativo');
  });

  it('conflito do servidor (já concluída): mostra a mensagem e lê a lista de novo', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const { HttpError } = await import('@/lib/errors');
    vi.spyOn(mockApi, 'cancelScan').mockRejectedValue(
      new HttpError(
        409,
        'VARREDURA_JA_CONCLUIDA',
        'A varredura já foi concluída e não pode mais ser cancelada',
      ),
    );
    const listScans = vi.spyOn(mockApi, 'listScans');
    const user = userEvent.setup();
    renderAsAnalyst();
    await screen.findByRole('option', { name: /db-central.*em andamento/ });
    const before = listScans.mock.calls.length;
    await user.click(within(rowOf('db-central')).getByRole('button', { name: /Cancelar a varredura/ }));

    expect(await screen.findByTestId('form-error')).toHaveTextContent(
      'A varredura já foi concluída e não pode mais ser cancelada',
    );
    expect(listScans.mock.calls.length).toBe(before + 1);
    expect(screen.getByTestId('scan-action-notice')).toHaveTextContent('');
  });
});
