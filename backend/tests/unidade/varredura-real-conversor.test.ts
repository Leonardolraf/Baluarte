// W01 — conversao da saida REAL do OWASP ZAP e do Nuclei em Finding, allowlist e progresso.
// Sem banco e sem rede. As fixtures em tests/fixtures/varredura-real/ sao saida real, capturada em
// 04/12/2026 contra o OWASP Juice Shop v20.4.0 num conteiner local (rede interna do Docker):
//  - zap-2.17.0-juice-shop-alertas.json: /JSON/alert/view/alerts/ do ZAP 2.17.0 depois do spider
//    e da analise passiva (238 alertas de 3 tipos; guardadas as 3 primeiras ocorrencias de cada
//    tipo para o arquivo ficar pequeno);
//  - nuclei-3.11.1-juice-shop.jsonl e .stderr.jsonl: execucao completa (modelos HTTP da
//    nuclei-templates v10.5.2, 20 req/s, Juice Shop com 3 GiB): 100%, 26 erros em 12.489
//    requisicoes e 1 resultado (metricas do Prometheus expostas);
//  - nuclei-3.11.1-parou-22-porcento.stderr.jsonl: estatisticas (-stats -sj) de uma execucao que
//    o corte padrao de erros por host encerrou em 22%, com codigo 0 e nenhum resultado;
//  - nuclei-3.11.1-alvo-caiu.stderr.jsonl: o Juice Shop caiu (falta de memoria) no meio e o
//    Nuclei "chegou a 100%" com mais erros que requisicoes e nenhum resultado.
// O nome do conteiner do alvo foi trocado de "w01-juice" para "juice-shop" (o do Compose).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { notaCvss, faixaCvss } from '../../src/services/cvss.service.js';
import {
  achadosDoNuclei,
  achadosDoZap,
  alvoDoHost,
  alvoNaoRespondeu,
  categoriaDoCwe,
  ConfiguracaoVarreduraInvalida,
  estatisticaNuclei,
  lerAlvosAutorizados,
  lerFerramentas,
  lerJsonlNuclei,
  percentualNuclei,
  progressoDaFase,
  textoLimpo,
  VETOR_REFERENCIA,
  type ResultadoNuclei,
} from '../../src/models/varreduraReal.model.js';

const fixture = (nome: string) =>
  readFileSync(fileURLToPath(new URL(`../fixtures/varredura-real/${nome}`, import.meta.url)), 'utf8');

describe('allowlist (VARREDURA_REAL_ALVOS)', () => {
  it('vazia ou ausente = nenhum alvo (desligado por omissao)', () => {
    assert.deepEqual(lerAlvosAutorizados(undefined), []);
    assert.deepEqual(lerAlvosAutorizados('  '), []);
  });

  it('aceita URL base com porta e compara o host exato, sem caixa', () => {
    const alvos = lerAlvosAutorizados('http://juice-shop:3000, https://App.Interna.local');
    assert.deepEqual(alvos, [
      { host: 'juice-shop', url: 'http://juice-shop:3000' },
      { host: 'app.interna.local', url: 'https://app.interna.local' },
    ]);
    assert.equal(alvoDoHost(alvos, 'JUICE-SHOP')?.url, 'http://juice-shop:3000');
    assert.equal(alvoDoHost(alvos, 'shop'), null, 'sem casamento parcial');
    assert.equal(alvoDoHost(alvos, 'evil.juice-shop'), null, 'sem sufixo');
    assert.equal(alvoDoHost(alvos, 'interna.local'), null);
  });

  for (const ruim of [
    'juice-shop:3000',
    'ftp://juice-shop',
    'http://juice-shop:3000/admin',
    'http://juice-shop/?x=1',
    'http://user:senha@juice-shop',
    'http://*.empresa.com',
    'http://a, http://A',
    'nao e url',
  ])
    it(`recusa a lista inteira com "${ruim}"`, () => {
      assert.throws(() => lerAlvosAutorizados(ruim), ConfiguracaoVarreduraInvalida);
    });

  it('ferramentas: zap e nuclei por padrao; valor desconhecido invalida', () => {
    assert.deepEqual(lerFerramentas(undefined), ['zap', 'nuclei']);
    assert.deepEqual(lerFerramentas('NUCLEI'), ['nuclei']);
    assert.throws(() => lerFerramentas('zap,nmap'), ConfiguracaoVarreduraInvalida);
  });
});

describe('vetores de referencia', () => {
  it('a nota sai do vetor e cai na faixa da severidade da ferramenta', () => {
    const esperado = { low: [3.1, 'Baixo'], medium: [5.4, 'Médio'], high: [8.2, 'Alto'], critical: [9.8, 'Crítico'] } as const;
    for (const [sev, [nota, faixa]] of Object.entries(esperado)) {
      const n = notaCvss(VETOR_REFERENCIA[sev as keyof typeof VETOR_REFERENCIA]);
      assert.equal(n, nota, sev);
      assert.equal(faixaCvss(n!), faixa);
    }
  });
});

describe('OWASP ZAP (saida real)', () => {
  const { alerts } = JSON.parse(fixture('zap-2.17.0-juice-shop-alertas.json'));
  const conv = achadosDoZap(alerts, '2.17.0');

  it('um achado por tipo de alerta; informativo fica de fora', () => {
    assert.equal(alerts.length, 9);
    assert.equal(conv.achados.length, 2, 'CORS e CSP (medios); o informativo 10109 sai');
    assert.equal(conv.ignorados, 3);
  });

  it('CSP ausente: A05 pela etiqueta do ZAP, CWE-693, nota do vetor, evidencia com regra e URLs', () => {
    const csp = conv.achados.find((a) => a.descricao.startsWith('Content Security Policy'))!;
    assert.equal(csp.categoriaOwasp, 'A05:2021 - Security Misconfiguration');
    assert.equal(csp.cwe, 'CWE-693');
    assert.equal(csp.cve, null);
    assert.equal(csp.cvssVetor, VETOR_REFERENCIA.medium);
    assert.equal(csp.cvss, notaCvss(csp.cvssVetor));
    assert.equal(csp.severidade, 'Médio');
    assert.match(csp.evidencia, /^OWASP ZAP 2\.17\.0, regra 10038 \(confiança (alta|média)\): 3 ocorrências em http:\/\/juice-shop:3000/);
    assert.match(csp.evidencia, /Vetor CVSS de referência pelo risco "Medium" do ZAP/);
    const passos = csp.remediacao as Array<{ titulo: string; esforco: string }>;
    assert.equal(passos[0].titulo, 'Correção indicada pelo OWASP ZAP');
    assert.ok(passos.every((p) => ['baixo', 'medio', 'alto'].includes(p.esforco)));
  });

  it('CORS: categoria pela etiqueta OWASP_2021 do proprio alerta', () => {
    const cors = conv.achados.find((a) => a.descricao.startsWith('Cross-Domain Misconfiguration'))!;
    assert.equal(cors.categoriaOwasp, 'A01:2021 - Broken Access Control');
    assert.equal(cors.cwe, 'CWE-264');
    assert.match(cors.evidencia, /Access-Control-Allow-Origin: \*/);
  });

  it('falso positivo e alerta sem etiqueta nem CWE mapeado (categoria padrao avisada)', () => {
    const base = { pluginId: '1', alertRef: '1', name: 'X', risk: 'High', confidence: 'Medium', cweid: '-1', url: 'http://a/' };
    const c = achadosDoZap([base, { ...base, alertRef: '2', confidence: 'False Positive' }], '2.17.0');
    assert.equal(c.achados.length, 1);
    assert.equal(c.ignorados, 1);
    assert.equal(c.achados[0].cwe, null, 'CWE -1 do ZAP nao vira CWE');
    assert.equal(c.achados[0].severidade, 'Alto');
    assert.match(c.achados[0].evidencia, /Categoria OWASP padrão/);
  });

  it('texto de ferramenta: HTML e controle saem, tamanho cortado', () => {
    assert.equal(textoLimpo('<p>a &amp; b</p>\n\u0000<b>c</b>', 100), 'a & b c');
    assert.equal(textoLimpo('x'.repeat(50), 10).length, 10);
  });
});

describe('Nuclei', () => {
  const resultado = (extra: Partial<ResultadoNuclei> & { info?: ResultadoNuclei['info'] }): ResultadoNuclei => ({
    'template-id': 'modelo',
    'matched-at': 'http://juice-shop:3000/x',
    host: 'http://juice-shop:3000',
    ...extra,
  });

  it('saida real: metricas do Prometheus expostas, vetor publicado no modelo, CWE-200 -> A01', () => {
    const resultados = lerJsonlNuclei(fixture('nuclei-3.11.1-juice-shop.jsonl'));
    assert.equal(resultados.length, 1);
    const c = achadosDoNuclei(resultados, 'v3.11.1');
    const [a] = c.achados;
    assert.equal(c.ignorados, 0);
    assert.equal(a.cwe, 'CWE-200');
    assert.equal(a.cve, null, 'cve-id null no modelo');
    assert.equal(a.categoriaOwasp, 'A01:2021 - Broken Access Control');
    assert.equal(a.cvssVetor, 'CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:L/I:N/A:N');
    assert.equal(a.cvss, 5.3, 'a nota sai do vetor (e coincide com a cvss-score publicada)');
    assert.equal(a.severidade, 'Médio');
    assert.match(a.descricao, /^Prometheus Metrics - Detect: Prometheus metrics page was detected\.$/);
    assert.match(a.evidencia, /^Nuclei v3\.11\.1, modelo prometheus-metrics: 1 ocorrência em http:\/\/juice-shop:3000\/metrics\. Vetor CVSS publicado no modelo\.$/);
    const passos = a.remediacao as Array<{ titulo: string; descricao: string }>;
    assert.equal(passos[0].titulo, 'Analisar e corrigir', 'o modelo nao traz remediacao');
    assert.match(passos[1].descricao, /hackerone\.com\/reports\/1026196/);
  });

  it('estatistica real da execucao completa: 100% e poucos erros, resultado vale', () => {
    const linhas = fixture('nuclei-3.11.1-juice-shop.stderr.jsonl').trim().split(/\r?\n/);
    assert.equal(percentualNuclei(linhas.at(-1)!), 100);
    assert.deepEqual(estatisticaNuclei(linhas.at(-1)!), { requisicoes: 12489, erros: 26 });
    assert.equal(alvoNaoRespondeu(estatisticaNuclei(linhas.at(-1)!)!), false);
  });

  it('vetor publicado no modelo (3.0 vira 3.1) e CVE -> A06', () => {
    const c = achadosDoNuclei(
      [
        resultado({
          'template-id': 'CVE-2021-1234',
          info: {
            name: 'Falha X',
            severity: 'critical',
            classification: { 'cve-id': ['cve-2021-1234'], 'cwe-id': ['cwe-89'], 'cvss-metrics': 'CVSS:3.0/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H' },
          },
        }),
      ],
      'v3.11.1',
    );
    const [a] = c.achados;
    assert.equal(a.cve, 'CVE-2021-1234');
    assert.equal(a.cwe, 'CWE-89');
    assert.equal(a.categoriaOwasp, 'A06:2021 - Vulnerable and Outdated Components');
    assert.equal(a.cvssVetor, 'CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H');
    assert.equal(a.cvss, 9.8);
    assert.match(a.evidencia, /Vetor CVSS publicado no modelo \(3\.0; nota pela fórmula 3\.1\)/);
  });

  it('sem vetor: o de referencia da severidade; categoria pelo CWE ou pela etiqueta', () => {
    const c = achadosDoNuclei(
      [
        resultado({ 'template-id': 'a', info: { name: 'A', severity: 'high', classification: { 'cwe-id': ['cwe-79'] } } }),
        resultado({ 'template-id': 'b', info: { name: 'B', severity: 'low', tags: ['exposure', 'files'] } }),
        resultado({ 'template-id': 'b', 'matched-at': 'http://juice-shop:3000/y', info: { name: 'B', severity: 'low' } }),
        resultado({ 'template-id': 'c', info: { name: 'C', severity: 'info' } }),
      ],
      'v3.11.1',
    );
    assert.equal(c.achados.length, 2);
    assert.equal(c.ignorados, 1, 'info fica de fora');
    const [a, b] = c.achados;
    assert.equal(a.categoriaOwasp, 'A03:2021 - Injection');
    assert.equal(a.cvssVetor, VETOR_REFERENCIA.high);
    assert.equal(b.categoriaOwasp, 'A05:2021 - Security Misconfiguration');
    assert.match(b.evidencia, /2 ocorrências em http:\/\/juice-shop:3000\/x; http:\/\/juice-shop:3000\/y/);
    assert.match(b.evidencia, /Vetor CVSS de referência pela severidade "low"/);
  });

  it('jsonl: so linhas de resultado; estatistica e log ficam de fora', () => {
    const texto = [
      '{"template-id":"a","info":{"severity":"low"}}',
      '{"duration":"0:00:05","percent":"3","requests":"426","errors":"0"}',
      '[INF] log qualquer',
      '{quebrado',
    ].join('\n');
    assert.equal(lerJsonlNuclei(texto).length, 1);
  });

  it('estatistica real: parou em 22% (corte de erros) e o worker enxerga', () => {
    const linhas = fixture('nuclei-3.11.1-parou-22-porcento.stderr.jsonl').trim().split(/\r?\n/);
    const ultimos = linhas.map(percentualNuclei).filter((p): p is number => p !== null);
    assert.equal(ultimos.at(-1), 22);
    assert.equal(lerJsonlNuclei(linhas.join('\n')).length, 0, 'estatistica nao e resultado');
  });

  it('estatistica real: alvo caiu no meio — 100% com mais erros que requisicoes nao vale', () => {
    const linhas = fixture('nuclei-3.11.1-alvo-caiu.stderr.jsonl').trim().split(/\r?\n/);
    const final = estatisticaNuclei(linhas.at(-1)!)!;
    assert.equal(percentualNuclei(linhas.at(-1)!), 100);
    assert.ok(final.erros > final.requisicoes);
    assert.equal(alvoNaoRespondeu(final), true);
    assert.equal(alvoNaoRespondeu({ requisicoes: 100, erros: 10 }), false);
  });
});

describe('categoria pelo CWE e progresso', () => {
  it('lista de CWEs mapeados do Top 10 2021', () => {
    assert.equal(categoriaDoCwe('CWE-89'), 'A03');
    assert.equal(categoriaDoCwe('CWE-918'), 'A10');
    assert.equal(categoriaDoCwe('CWE-693'), null);
    assert.equal(categoriaDoCwe(null), null);
  });

  it('progresso por fase: cresce, nunca chega a 100 antes de gravar', () => {
    const dois = ['zap', 'nuclei'] as const;
    assert.equal(progressoDaFase('zapSpider', 0, [...dois]), 3);
    assert.equal(progressoDaFase('nuclei', 100, [...dois]), 95);
    assert.equal(progressoDaFase('gravando', 100, [...dois]), 99);
    assert.equal(progressoDaFase('nuclei', 0, ['nuclei']), 3, 'so o Nuclei ocupa a faixa toda');
    assert.ok(progressoDaFase('zapPassivo', 50, [...dois]) > progressoDaFase('zapSpider', 100, [...dois]) - 1);
  });
});
