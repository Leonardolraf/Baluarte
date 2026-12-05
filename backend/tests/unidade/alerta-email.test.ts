// E-mail do alerta automatico (W04): assunto em uma linha so (o nome do alerta e texto livre) e o
// corpo com o link montado do FRONTEND_URL. Sem banco.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { montarEmail } from '../../src/services/disparoAlerta.service.js';

describe('montarEmail (W04)', () => {
  it('quebra de linha no nome do alerta nao vira cabecalho novo', () => {
    const email = montarEmail({ nome: 'Ana Lima', email: 'ana@empresa.com' }, [
      { id: '1', nomeAlerta: 'Crítico\r\nBcc: fora@x.com', titulo: 'CVSS 9.8: SQLi\n(ativo X)', link: '/vulnerabilities/abc' },
    ]);
    assert.ok(!/[\r\n]/.test(email.assunto));
    assert.equal(email.assunto, '[Baluarte] Alerta disparado: Crítico Bcc: fora@x.com');
    assert.match(email.texto, /^Olá, Ana\./);
    assert.ok(email.texto.includes('- Crítico Bcc: fora@x.com: CVSS 9.8: SQLi (ativo X)'));
    assert.ok(email.texto.includes('/vulnerabilities/abc'));
  });

  it('varios disparos: assunto com a contagem', () => {
    const itens = [1, 2, 3].map((n) => ({ id: String(n), nomeAlerta: 'A', titulo: `t${n}`, link: '/files' }));
    assert.equal(montarEmail({ nome: 'Bia', email: 'b@empresa.com' }, itens).assunto, '[Baluarte] 3 alertas disparados');
  });
});
