// W05: regras puras do agendamento de campanha (models/campanha.model.ts), sem banco.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  ANTECEDENCIA_MAXIMA_DIAS, AGENDAMENTO, aguardandoDisparo, atrasoDoDisparo, dadosDoAgendamento, lerAgendamento, statusEfetivo,
} from '../../src/models/campanha.model.js';
import { validar } from '../../src/utils/esquemas.js';
import { ErroNegocio } from '../../src/utils/resposta.js';

const agora = new Date('2026-12-04T12:00:00.000Z');
const codigo = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    assert.ok(e instanceof ErroNegocio);
    return `${(e as ErroNegocio).status} ${(e as ErroNegocio).codigo}`;
  }
  return 'ok';
};

describe('formato do agendarPara (AGENDAMENTO)', () => {
  it('aceita ISO 8601 com Z ou deslocamento; ausente passa', () => {
    for (const v of ['2026-12-05T09:00Z', '2026-12-05T09:00:00-03:00', '2026-12-05T09:00:00.123+00:00', undefined, ''])
      assert.equal(codigo(() => validar({ agendarPara: v }, AGENDAMENTO)), 'ok', String(v));
  });
  it('recusa sem fuso, data so, texto, numero e data impossivel', () => {
    for (const v of ['2026-12-05T09:00:00', '2026-12-05', 'amanha', 1764936000000, '2026-02-30T09:00:00Z', null, {}])
      assert.equal(codigo(() => validar({ agendarPara: v }, AGENDAMENTO)), '400 AGENDAMENTO_INVALIDO', JSON.stringify(v));
  });
});

describe('lerAgendamento', () => {
  it('ausente = envio imediato (null)', () => {
    assert.equal(lerAgendamento(undefined, agora), null);
    assert.equal(lerAgendamento('', agora), null);
  });
  it('futuro passa; o fuso vale (09:00 -03:00 = 12:00 Z)', () => {
    assert.equal(lerAgendamento('2026-12-05T09:00:00-03:00', agora)!.toISOString(), '2026-12-05T12:00:00.000Z');
  });
  it('agora ou passado: 422', () => {
    assert.equal(codigo(() => lerAgendamento(agora.toISOString(), agora)), '422 AGENDAMENTO_INVALIDO');
    assert.equal(codigo(() => lerAgendamento('2026-12-04T11:59:59Z', agora)), '422 AGENDAMENTO_INVALIDO');
  });
  it(`ate ${ANTECEDENCIA_MAXIMA_DIAS} dias a frente`, () => {
    const limite = new Date(agora.getTime() + ANTECEDENCIA_MAXIMA_DIAS * 86_400_000);
    assert.equal(lerAgendamento(limite.toISOString(), agora)!.getTime(), limite.getTime());
    assert.equal(codigo(() => lerAgendamento(new Date(limite.getTime() + 1000).toISOString(), agora)), '422 AGENDAMENTO_INVALIDO');
  });
});

describe('status e atraso', () => {
  const enviado = [{ enviadoEm: agora }];
  it('cancelada vira CANCELADA; ENCERRADA gravada continua vencendo', () => {
    assert.equal(statusEfetivo('AGENDADA', [], agora), 'CANCELADA');
    assert.equal(statusEfetivo('AGENDADA', enviado, null), 'ATIVA');
    assert.equal(statusEfetivo('AGENDADA', [], null), 'AGENDADA');
    assert.equal(statusEfetivo('ENCERRADA', [], agora), 'ENCERRADA');
  });
  it('atraso em segundos, nunca negativo; nulo sem disparo ou sem agendamento', () => {
    assert.equal(atrasoDoDisparo(agora, new Date(agora.getTime() + 7_200_000)), 7200);
    assert.equal(atrasoDoDisparo(agora, new Date(agora.getTime() - 5000)), 0);
    assert.equal(atrasoDoDisparo(agora, null), null);
    assert.equal(atrasoDoDisparo(null, agora), null);
  });
  it('aguardandoDisparo so para agendada nem disparada nem cancelada', () => {
    assert.equal(aguardandoDisparo({ agendadaPara: agora, disparadaEm: null, canceladaEm: null }), true);
    assert.equal(aguardandoDisparo({ agendadaPara: agora, disparadaEm: agora, canceladaEm: null }), false);
    assert.equal(aguardandoDisparo({ agendadaPara: agora, disparadaEm: null, canceladaEm: agora }), false);
    assert.equal(aguardandoDisparo({ agendadaPara: null, disparadaEm: null, canceladaEm: null }), false);
  });
  it('dadosDoAgendamento: campanha imediata (campos ausentes) sai toda nula', () => {
    assert.deepEqual(dadosDoAgendamento({}), {
      agendadaPara: null, disparadaEm: null, atrasoDisparoSegundos: null, canceladaEm: null, motivoCancelamento: null,
    });
  });
});
