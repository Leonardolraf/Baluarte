import { render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AuthUser, RBACRole, Vulnerability } from '@/types';
import { AuthProvider } from '@/contexts/AuthContext';
import { buildMockToken } from '@/lib/jwt';
import { tokenStorage, userStorage } from '@/lib/storage';
import { originFromParam, originHref } from '@/lib/vulnOrigin';
import { mockApi } from '@/mocks/api';
import { MOCK_USERS } from '@/mocks/data';
import {
  toDashboard,
  toOriginCount,
  toVulnerability,
  toVulnerabilityList,
  type BackendDashboard,
  type BackendFinding,
} from '@/services/adapters';
import DashboardPage from '@/pages/Dashboard/DashboardPage';
import VulnListPage from '@/pages/Vulnerabilities/VulnListPage';

// DT37 — achados de estação removida: a origem do achado (varredura, estação inscrita, estação
// removida) nos adapters, no filtro da lista (inclusive vindo da URL) e no aviso do dashboard.

function session(role: RBACRole) {
  const found = MOCK_USERS.find((u) => u.role === role && u.status !== 'inactive')!;
  const user: AuthUser = { id: found.id, name: found.name, email: found.email, role: found.role };
  const token = buildMockToken({ sub: user.id, email: user.email, name: user.name, role: user.role });
  tokenStorage.set(token);
  userStorage.set(user);
  return { status: 'authenticated' as const, token, user };
}

function renderAt(path: string, element: JSX.Element, role: RBACRole = 'analyst') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <AuthProvider initialSession={session(role)} revalidateOnMount={false}>
        {element}
      </AuthProvider>
    </MemoryRouter>,
  );
}

const ISO = '2026-12-01T10:00:00.000Z';

function finding(overrides: Partial<BackendFinding> = {}): BackendFinding {
  return {
    id: 'f-1',
    ativo: 'ws-antiga.local',
    ativoNome: 'ws-antiga',
    categoria: 'A06:2021 - Vulnerable and Outdated Components',
    cvss: 7.5,
    severidade: 'Alto',
    status: 'Aberta',
    descricao: 'CVE-2024-1000 em openssl 3.0',
    evidencia: 'Inventário do osquery',
    detectadoEm: ISO,
    ...overrides,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('adapters — origem do achado', () => {
  it('lê a contagem por origem; ausente ou incompleta é null, nunca zeros', () => {
    expect(toOriginCount({ scanner: 3, estacao: 5, estacaoRemovida: 2 })).toEqual({
      scanner: 3,
      station: 5,
      removedStation: 2,
    });
    expect(toOriginCount(undefined)).toBeNull();
    expect(toOriginCount({ scanner: 3 } as never)).toBeNull();
  });

  it('lista: o resumo traz byOrigin; API anterior ao DT37 deixa null', () => {
    const resumo = { total: 10, porOrigem: { scanner: 3, estacao: 5, estacaoRemovida: 2 } };
    expect(toVulnerabilityList([], resumo, { page: 1, pageSize: 20 }).summary.byOrigin).toEqual({
      scanner: 3,
      station: 5,
      removedStation: 2,
    });
    expect(toVulnerabilityList([], { total: 10 }, { page: 1, pageSize: 20 }).summary.byOrigin).toBeNull();
  });

  it('achado de estação removida leva nome, host e data; os demais, null', () => {
    expect(
      toVulnerability(
        finding({ estacaoRemovida: { nome: 'ws-antiga', host: 'ws-antiga.local', removidaEm: ISO } }),
      ).removedStation,
    ).toEqual({ name: 'ws-antiga', host: 'ws-antiga.local', removedAt: ISO });
    expect(
      toVulnerability(finding({ estacaoRemovida: { nome: 'ws-x', host: null, removidaEm: null } }))
        .removedStation,
    ).toEqual({ name: 'ws-x', host: null, removedAt: null });
    expect(toVulnerability(finding()).removedStation).toBeNull();
  });

  it('dashboard: abertas por origem só para quem recebe a parte técnica', () => {
    const base: BackendDashboard = {
      kpis: { vulnerabilidadesAbertas: 4, criticas: 1, resilienciaPhishing: 0, ativosMonitorados: 3 },
      distribuicaoSeveridade: { Alto: 4 },
      vulnerabilidadesPorOrigem: { scanner: 1, estacao: 2, estacaoRemovida: 1 },
      vulnerabilidadesRecentes: [],
      alertas: [],
      campanhas: [],
      funil: null,
      campanhaAtiva: null,
    };
    expect(toDashboard(base).openByOrigin).toEqual({ scanner: 1, station: 2, removedStation: 1 });
    expect(toDashboard({ ...base, vulnerabilidadesPorOrigem: undefined }).openByOrigin).toBeNull();
    expect(
      toDashboard({
        ...base,
        kpis: { ...base.kpis, vulnerabilidadesAbertas: null },
        distribuicaoSeveridade: null,
        vulnerabilidadesPorOrigem: null,
      }).openByOrigin,
    ).toBeNull();
  });
});

describe('lib/vulnOrigin', () => {
  it('converte o parâmetro da URL e monta o link; valor desconhecido vira "todas"', () => {
    expect(originFromParam('estacao-removida')).toBe('removed_station');
    expect(originFromParam('estacao')).toBe('station');
    expect(originFromParam('scanner')).toBe('scanner');
    expect(originFromParam('qualquer')).toBe('all');
    expect(originFromParam(null)).toBe('all');
    expect(originHref('removed_station')).toBe('/vulnerabilities?origem=estacao-removida');
  });
});

describe('VulnListPage — filtro de origem', () => {
  it('chega filtrada por ?origem=estacao-removida, com o seletor marcado e a marca na linha', async () => {
    const removida: Vulnerability = {
      ...toVulnerability(
        finding({ estacaoRemovida: { nome: 'ws-antiga', host: 'ws-antiga.local', removidaEm: ISO } }),
      ),
    };
    const spy = vi.spyOn(mockApi, 'listVulnerabilities').mockResolvedValue({
      items: [removida],
      summary: {
        total: 1,
        bySeverity: { critical: 0, high: 1, medium: 0, low: 0, info: 0 },
        byStatus: { open: 1, in_review: 0, remediating: 0, resolved: 0, accepted: 0 },
        assets: 1,
        byOrigin: { scanner: 0, station: 0, removedStation: 1 },
      },
      page: 1,
      pageSize: 20,
    });
    renderAt('/vulnerabilities?origem=estacao-removida', <VulnListPage />);
    const row = await screen.findByTestId('vuln-row');
    expect(within(row).getByTestId('removed-station-tag')).toHaveTextContent('Estação removida');
    expect(spy.mock.calls[0]![0]).toMatchObject({ origin: 'removed_station' });
    expect(screen.getByLabelText('Origem')).toHaveValue('removed_station');
    expect(screen.getByTestId('removed-station-count')).toHaveTextContent('1 de estação removida');
  });

  it('sem parâmetro, "Todas" e nenhuma contagem de removidas quando não há', async () => {
    const spy = vi.spyOn(mockApi, 'listVulnerabilities');
    renderAt('/vulnerabilities', <VulnListPage />);
    await screen.findAllByTestId('vuln-row');
    expect(spy.mock.calls[0]![0]).toMatchObject({ origin: 'all' });
    expect(screen.getByLabelText('Origem')).toHaveValue('all');
    expect(screen.queryByTestId('removed-station-count')).not.toBeInTheDocument();
  });
});

describe('DashboardPage — vulnerabilidades de estações removidas', () => {
  it('o KPI de abertas diz quantas vêm de estações removidas', async () => {
    const original = mockApi.getDashboard.bind(mockApi);
    vi.spyOn(mockApi, 'getDashboard').mockImplementation(async () => ({
      ...(await original()),
      openByOrigin: { scanner: 5, station: 3, removedStation: 2 },
    }));
    renderAt('/dashboard', <DashboardPage />, 'admin');
    await waitFor(() => expect(screen.getByText('inclui 2 de estações removidas')).toBeInTheDocument());
  });

  it('sem removidas (ou API anterior), nenhum aviso', async () => {
    renderAt('/dashboard', <DashboardPage />, 'admin');
    await screen.findByText('Vulnerabilidades abertas');
    expect(screen.queryByText(/de estações removidas/)).not.toBeInTheDocument();
  });
});
