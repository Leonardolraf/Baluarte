import { describe, expect, it } from 'vitest';
import {
  fromCampaignInput,
  fromCampaignScheduleUpdate,
  toCampaignSchedule,
  toCampaign,
  type BackendCampaign,
  toVulnerability,
  type BackendFinding,
  fromNotificationPreferences,
  toNotificationPreferences,
  toTraining,
  type BackendTraining,
} from '@/services/adapters';

// Adapters das rotas adicionais do backend (preferências, campanha com vários
// destinatários e treinamento com vínculo de campanha).

function backendTraining(overrides: Partial<BackendTraining> = {}): BackendTraining {
  return {
    tipoAtaque: 'Phishing por Autoridade',
    titulo: 'Quando o "chefe" pede algo fora do processo',
    codigoModulo: 'US-006',
    duracaoMin: 7,
    progresso: 0,
    campanha: 'Simulação Q3 – Financeiro',
    sinaisAlerta: ['Pedido sigiloso vindo de uma chefia'],
    boasPraticas: ['Confirme o pedido por outro canal'],
    ...overrides,
  };
}

describe('services/adapters — preferências de notificação', () => {
  it('converte os campos em português do backend e faz a volta sem perder nada', () => {
    const prefs = toNotificationPreferences({
      alertasEmail: false,
      somenteCriticas: true,
      resumoSemanal: false,
      relatoriosCampanha: true,
      atualizadoEm: '2026-09-11T12:00:00.000Z',
    });
    expect(prefs).toEqual({
      emailAlerts: false,
      criticalOnly: true,
      weeklyDigest: false,
      campaignReports: true,
    });
    expect(fromNotificationPreferences(prefs)).toEqual({
      alertasEmail: false,
      somenteCriticas: true,
      resumoSemanal: false,
      relatoriosCampanha: true,
    });
  });
});

describe('services/adapters — campanha com vários destinatários', () => {
  it('envia `destinatario` (contrato original) e `destinatarios[]` normalizados e sem duplicatas', () => {
    const payload = fromCampaignInput({
      name: '  Simulação Q3 – Financeiro ',
      template: 'authority',
      targetGroup: 'Financeiro',
      scheduledAt: '2026-10-01T09:00:00.000Z',
      recipients: [' Ana.Souza@empresa.com', 'bruno.lima@empresa.com', 'ana.souza@empresa.com', ''],
    });
    expect(payload).toEqual({
      nome: 'Simulação Q3 – Financeiro',
      destinatario: 'ana.souza@empresa.com',
      destinatarios: ['ana.souza@empresa.com', 'bruno.lima@empresa.com'],
      template: 'autoridade',
      // W05: agendada de verdade; o servidor dispara na data.
      agendarPara: '2026-10-01T09:00:00.000Z',
    });
  });

  it('W05: "enviar agora" não manda agendarPara; a data local vira ISO com fuso', () => {
    const base = {
      name: 'Agora',
      template: 'urgency' as const,
      targetGroup: '',
      scheduledAt: '2026-12-20T09:00',
      recipients: ['a@empresa.com'],
    };
    expect(fromCampaignInput({ ...base, sendNow: true })).not.toHaveProperty('agendarPara');
    expect(fromCampaignInput(base).agendarPara).toBe(new Date('2026-12-20T09:00').toISOString());
  });
});

describe('services/adapters — agendamento da campanha (W05)', () => {
  const base = {
    id: 'c-1',
    nome: 'X',
    template: 'urgencia',
    status: 'AGENDADA',
    destinatarios: 2,
    taxaClique: 0,
    criadoEm: '2026-12-01T10:00:00.000Z',
  };

  it('sem agendadaPara (enviada na criação ou API antiga): schedule nulo e scheduledAt = criação', () => {
    expect(toCampaignSchedule({})).toBeNull();
    const c = toCampaign({ ...base, enviados: 2 });
    expect(c.schedule).toBeNull();
    expect(c.scheduledAt).toBe(base.criadoEm);
    expect(c.startedAt).toBe(base.criadoEm);
  });

  it('agendada esperando: pendente, scheduledAt = data marcada, ainda não iniciada', () => {
    const c = toCampaign({ ...base, agendadaPara: '2026-12-10T12:00:00.000Z', enviados: 0 });
    expect(c.schedule).toEqual({
      at: '2026-12-10T12:00:00.000Z',
      dispatchedAt: null,
      delaySeconds: null,
      cancelledAt: null,
      cancelReason: null,
      pending: true,
    });
    expect(c.scheduledAt).toBe('2026-12-10T12:00:00.000Z');
    expect(c.startedAt).toBeNull();
  });

  it('disparada com atraso e cancelada com motivo', () => {
    const disparada = toCampaign({
      ...base,
      status: 'ATIVA',
      agendadaPara: '2026-12-10T12:00:00.000Z',
      disparadaEm: '2026-12-10T14:00:00.000Z',
      atrasoDisparoSegundos: 7200,
    });
    expect(disparada.schedule).toMatchObject({ pending: false, delaySeconds: 7200 });
    expect(disparada.startedAt).toBe('2026-12-10T14:00:00.000Z');
    const cancelada = toCampaign({
      ...base,
      status: 'CANCELADA',
      agendadaPara: '2026-12-10T12:00:00.000Z',
      disparadaEm: '2026-12-10T12:00:05.000Z',
      canceladaEm: '2026-12-10T12:00:05.000Z',
      motivoCancelamento: 'SEM_DESTINATARIOS_ELEGIVEIS',
    });
    expect(cancelada.status).toBe('cancelled');
    expect(cancelada.schedule).toMatchObject({ pending: false, cancelReason: 'no_eligible_recipients' });
  });

  it('PATCH leva só o que mudou, com o template no rótulo da API', () => {
    expect(fromCampaignScheduleUpdate({ name: ' Nova ', template: 'curiosity' })).toEqual({
      nome: 'Nova',
      template: 'curiosidade',
    });
    expect(fromCampaignScheduleUpdate({ scheduledAt: '2026-12-20T09:00:00.000Z' })).toEqual({
      agendarPara: '2026-12-20T09:00:00.000Z',
    });
  });
});

describe('services/adapters — treinamento', () => {
  it('liga o treinamento à campanha e lê a conclusão informada pelo backend', () => {
    const pending = toTraining('evt-1', backendTraining({ idCampanha: 'camp-9' }));
    expect(pending).toMatchObject({
      id: 'evt-1',
      campaignId: 'camp-9',
      completed: false,
      completedAt: null,
      attackType: 'Phishing por Autoridade',
      moduleCode: 'US-006',
    });

    const done = toTraining(
      'evt-1',
      backendTraining({ progresso: 100, concluidoEm: '2026-09-11T10:30:00.000Z', idCampanha: null }),
    );
    expect(done).toMatchObject({
      campaignId: null,
      completed: true,
      progress: 100,
      completedAt: '2026-09-11T10:30:00.000Z',
    });
  });
});

// DT33 — "Componente afetado" nao pode ser a categoria OWASP.
//
// O adaptador preenchia `affectedComponent` com a categoria OWASP, entao o campo rotulado
// "Componente afetado" mostrava "Vulnerable and Outdated Components" em producao. No mock
// aparecia "log4j-core" e por isso parecia certo na demonstracao. O unico componente que o
// servidor conhece de verdade e o `programa` dos achados de estacao (B14).

function backendFinding(overrides: Partial<BackendFinding> = {}): BackendFinding {
  return {
    id: 'f-900',
    ativo: 'api.empresa.com',
    ativoNome: 'API de Pagamentos',
    categoria: 'A06:2021 - Vulnerable and Outdated Components',
    cvss: 9.8,
    severidade: 'Crítico',
    status: 'Aberta',
    descricao: 'Biblioteca desatualizada com execução remota de código.',
    evidencia: 'trecho do log',
    detectadoEm: '2026-10-01T12:00:00.000Z',
    ...overrides,
  };
}

describe('services/adapters — componente afetado (DT33)', () => {
  it('achado de estação: usa o programa e a versão que o servidor mandou', () => {
    const v = toVulnerability(backendFinding({ programa: 'Mozilla Firefox', programaVersao: '128.1.0' }));
    expect(v.affectedComponent).toBe('Mozilla Firefox');
    expect(v.affectedVersion).toBe('128.1.0');
  });

  it('achado do scanner: componente desconhecido vira null, nunca a categoria OWASP', () => {
    const v = toVulnerability(backendFinding());
    expect(v.affectedComponent).toBeNull();
    expect(v.affectedVersion).toBeNull();
    // A categoria continua existindo, no campo dela.
    expect(v.owaspCategory).toBe('Vulnerable and Outdated Components');
    expect(v.affectedComponent).not.toBe(v.owaspCategory);
  });
});

// Lista de campanhas: o alcance e um dado do servidor, nao uma deducao do status.
//
// Contexto medido em 19/10/2026: nenhum caminho da API tira a campanha de AGENDADA
// (campanha.repository.ts escreve so esse status), entao derivar o envio do status zerava o
// alcance de toda campanha criada pela plataforma — inclusive a `Fake Invoice Julho` do
// seed-demo, com `enviadoEm` gravado nos 180 eventos. O backend passou a mandar `enviados`
// (fix/campanha-enviados); aqui fica a prova de que a tela usa o dado e nao a deducao.

function backendCampaign(overrides: Partial<BackendCampaign> = {}): BackendCampaign {
  return {
    id: 'camp-900',
    nome: 'Fake Invoice Julho',
    template: 'curiosidade',
    status: 'AGENDADA',
    destinatarios: 180,
    taxaClique: 10,
    criadoEm: '2026-10-01T12:00:00.000Z',
    ...overrides,
  };
}

describe('services/adapters — alcance da lista de campanhas', () => {
  it('usa `enviados` do servidor mesmo com a campanha em AGENDADA', () => {
    const c = toCampaign(backendCampaign({ enviados: 180 }));
    expect(c.status).toBe('scheduled');
    expect(c.metrics.sent).toBe(180);
    // Com envio, a data de inicio deixa de ser nula e o clique sai da taxa real.
    expect(c.startedAt).not.toBeNull();
    expect(c.metrics.clicked).toBe(18);
  });

  it('campanha sem nenhum envio continua com alcance zero', () => {
    const c = toCampaign(backendCampaign({ enviados: 0, taxaClique: 0 }));
    expect(c.metrics.sent).toBe(0);
    expect(c.startedAt).toBeNull();
  });

  it('sem o campo (API antiga) mantem a conta de antes, sem piorar', () => {
    const agendada = toCampaign(backendCampaign());
    expect(agendada.metrics.sent).toBe(0);
    const ativa = toCampaign(backendCampaign({ status: 'ATIVA' }));
    expect(ativa.metrics.sent).toBe(180);
  });

  it('abertura da lista e desconhecida, nunca zero', () => {
    const c = toCampaign(backendCampaign({ enviados: 180 }));
    // A lista nao traz abertura: afirmar 0 diria "ninguem abriu" sobre uma campanha que
    // pode ter sido aberta por todos. Quem tem o funil e o relatorio da campanha.
    expect(c.metrics.opened).toBeNull();
    expect(c.metrics.openRate).toBeNull();
  });
});

// DT39: a lista mostrava "Abertos —" e "Treinados 0%" para campanha que tinha sido aberta e
// treinada. A API passa a mandar o funil e `treinados` por campanha (mesma regra do detalhe).
describe('services/adapters — funil e treinados da lista (DT39)', () => {
  const funil = {
    enviados: { valor: 4, pct: 100 },
    abertos: { valor: 3, pct: 75 },
    clicados: { valor: 2, pct: 50 },
    submeteram: { valor: 1, pct: 25 },
    reportaram: { valor: 1, pct: 25 },
  };

  it('com `funil` e `treinados`, usa os numeros do servidor', () => {
    const c = toCampaign(
      backendCampaign({ destinatarios: 5, enviados: 4, taxaClique: 50, funil, treinados: 1 }),
    );
    expect(c.metrics.sent).toBe(4);
    expect(c.metrics.opened).toBe(3);
    expect(c.metrics.openRate).toBe(75);
    expect(c.metrics.clicked).toBe(2);
    expect(c.metrics.clickRate).toBe(50);
    expect(c.metrics.submitted).toBe(1);
    expect(c.metrics.reported).toBe(1);
    expect(c.metrics.trained).toBe(1);
    // Treinados e sobre quem clicou, como no relatorio da campanha.
    expect(c.metrics.trainedRate).toBe(50);
  });

  it('`treinados: 0` do servidor e medicao: 0%, nao desconhecido', () => {
    const c = toCampaign(backendCampaign({ enviados: 4, taxaClique: 50, funil, treinados: 0 }));
    expect(c.metrics.trained).toBe(0);
    expect(c.metrics.trainedRate).toBe(0);
  });

  it('sem `funil` e sem `treinados` (API antiga): abertura e treinamento desconhecidos, nunca 0', () => {
    const c = toCampaign(backendCampaign({ enviados: 180 }));
    expect(c.metrics.opened).toBeNull();
    expect(c.metrics.openRate).toBeNull();
    expect(c.metrics.trained).toBeNull();
    expect(c.metrics.trainedRate).toBeNull();
  });

  it('`treinados` sem `funil`: treinamento medido, abertura segue desconhecida', () => {
    const c = toCampaign(backendCampaign({ enviados: 10, taxaClique: 40, treinados: 2 }));
    expect(c.metrics.opened).toBeNull();
    expect(c.metrics.clicked).toBe(4);
    expect(c.metrics.trained).toBe(2);
    expect(c.metrics.trainedRate).toBe(50);
  });
});
