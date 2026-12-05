// EXIGIR_FUNNEL (B39, config/exigirFunnel.ts): "", "0" ou ausente = desligado; "1" = ligado;
// qualquer outro valor impede a API de subir, no padrao do TRUST_PROXY. Sem banco: a subida e o
// src/server.ts de verdade num processo filho, que falha antes de abrir a porta. O middleware em
// si e testado sem servidor, com req/res minimos.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { NextFunction, Request, Response } from 'express';
import { ExigirFunnelInvalido, lerExigirFunnel } from '../../src/config/exigirFunnel.js';
import { exigirFunnel } from '../../src/middlewares/exigirFunnel.middleware.js';

const RAIZ_BACKEND = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

describe('lerExigirFunnel', () => {
  for (const [valor, ligado] of [[undefined, false], ['', false], ['0', false], ['1', true]] as const) {
    it(`aceita ${JSON.stringify(valor)} → ${ligado ? 'ligado' : 'desligado'}`, () => {
      assert.equal(lerExigirFunnel(valor), ligado);
    });
  }

  for (const valor of ['true', 'false', 'sim', 'yes', 'on', '2', '-1', '01', ' 1', '1 ', '?1']) {
    it(`recusa ${JSON.stringify(valor)}`, () => {
      assert.throws(() => lerExigirFunnel(valor), (e: unknown) => e instanceof ExigirFunnelInvalido && /EXIGIR_FUNNEL inválido/.test(e.message));
    });
  }
});

/** Chama o middleware com o caminho e os cabecalhos dados; devolve se seguiu ou o status/corpo. */
function rodar(path: string, cabecalhos: Record<string, string> = {}) {
  const minusculos = Object.fromEntries(Object.entries(cabecalhos).map(([k, v]) => [k.toLowerCase(), v]));
  const req = { path, get: (nome: string) => minusculos[nome.toLowerCase()] } as unknown as Request;
  const saida: { seguiu: boolean; status?: number; corpo?: any } = { seguiu: false };
  const res = {
    status(s: number) {
      saida.status = s;
      return this;
    },
    json(c: unknown) {
      saida.corpo = c;
      return this;
    },
  } as unknown as Response;
  exigirFunnel(req, res, (() => (saida.seguiu = true)) as NextFunction);
  return saida;
}

describe('middleware exigirFunnel', () => {
  it('com Tailscale-Funnel-Request: ?1, segue', () => {
    assert.equal(rodar('/api/dashboard', { 'Tailscale-Funnel-Request': '?1' }).seguiu, true);
  });

  it('sem o cabeçalho: 403 ORIGEM_NAO_PERMITIDA', () => {
    const r = rodar('/api/dashboard');
    assert.equal(r.seguiu, false);
    assert.equal(r.status, 403);
    assert.equal(r.corpo.codigoErro, 'ORIGEM_NAO_PERMITIDA');
  });

  for (const valor of ['?0', '1', 'true', '?1, ?1']) {
    it(`valor ${JSON.stringify(valor)} não vale`, () => {
      assert.equal(rodar('/api/dashboard', { 'Tailscale-Funnel-Request': valor }).status, 403);
    });
  }

  for (const caminho of ['/health', '/health/', '/HEALTH', '/Health/']) {
    it(`${caminho} é exceção`, () => {
      assert.equal(rodar(caminho).seguiu, true);
    });
  }

  for (const caminho of ['/healthz', '/health/x', '/api/health', '/x/health', '/api/agentes/osquery/enroll']) {
    it(`${caminho} não é exceção`, () => {
      assert.equal(rodar(caminho).status, 403);
    });
  }
});

/** Porta TCP livre no loopback (nunca a 8080 do .env). */
function portaLivre(): Promise<number> {
  return new Promise((ok, falha) => {
    const s = createServer();
    s.once('error', falha);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as { port: number };
      s.close(() => ok(port));
    });
  });
}

/** Sobe src/server.ts com EXIGIR_FUNNEL=valor; termina quando o processo sai ou anuncia a porta. */
async function subirServidor(valor: string): Promise<{ codigo: number | null; subiu: boolean; saida: string }> {
  const porta = await portaLivre();
  const filho = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
    cwd: RAIZ_BACKEND,
    env: { ...process.env, EXIGIR_FUNNEL: valor, TRUST_PROXY: '', PORT: String(porta), NODE_ENV: 'test', JWT_SECRET: 'segredo-somente-para-testes' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let saida = '';
  return new Promise((ok, falha) => {
    const limite = setTimeout(() => {
      filho.kill();
      falha(new Error(`server.ts nem saiu nem subiu em 30 s:\n${saida}`));
    }, 30_000);
    const ler = (d: Buffer) => {
      saida += d.toString('utf8');
      if (saida.includes('API real ouvindo')) {
        clearTimeout(limite);
        filho.kill();
        ok({ codigo: null, subiu: true, saida });
      }
    };
    filho.stdout.on('data', ler);
    filho.stderr.on('data', ler);
    filho.on('exit', (codigo) => {
      clearTimeout(limite);
      ok({ codigo, subiu: false, saida });
    });
  });
}

describe('subida da API com EXIGIR_FUNNEL', () => {
  for (const valor of ['true', 'sim']) {
    it(`EXIGIR_FUNNEL=${valor}: a API não sobe e diz por quê`, async () => {
      const r = await subirServidor(valor);
      assert.equal(r.subiu, false, r.saida);
      assert.notEqual(r.codigo, 0, r.saida);
      assert.match(r.saida, /EXIGIR_FUNNEL inválido/);
    });
  }

  it('EXIGIR_FUNNEL=1: a API sobe (controle do teste acima)', async () => {
    const r = await subirServidor('1');
    assert.equal(r.subiu, true, r.saida);
  });
});
