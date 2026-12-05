// Infra compartilhada pelos testes de integracao (node:test + fetch).
//
// Cada arquivo de teste roda no seu proprio processo (`node --test`), entao cada um
// ganha um banco Postgres PROPRIO (baluarte_test_<nome>, no mesmo servidor do
// DATABASE_URL do .env ou de TEST_DATABASE_URL), recriado pelas migrations e semeado
// no import. Isso permite rodar as suites em paralelo sem que uma pise na outra.
// Trava: so roda contra servidor local (localhost/127.0.0.1/db), para nunca apagar
// um banco remoto (ex.: o Supabase) por engano.
//
// Uso, no topo do arquivo de teste (antes de importar a app):
//   import { prepararBanco, iniciarServidor, chamar, login, ... } from './helpers.js';
//   prepararBanco(import.meta.url);
//   const { app } = await import('../src/app.js');
//   before(() => iniciarServidor(app)); after(() => encerrarServidor());
import 'dotenv/config';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createPublicKey, generateKeyPairSync, type KeyObject } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Express } from 'express';
import jwt from 'jsonwebtoken';
// So funcoes puras do token (le o ambiente na hora do uso), seguro antes de prepararBanco.
import { kidDe } from '../src/services/token.service.js';

/** Senha que `criarUsuario` cadastra pelo link do convite (nao existe senha provisoria). */
export const SENHA_CONTA = 'Conta@1234';
export const ADMIN = { email: 'admin@empresa.com', senha: 'Admin@123' };
export const ANALISTA = { email: 'analista@empresa.com', senha: 'Senha@123' };

function npx(args: string): void {
  const r = spawnSync(`npx ${args}`, { shell: true, encoding: 'utf8', env: process.env });
  if (r.status !== 0) throw new Error(`falha em "npx ${args}":\n${r.stdout}\n${r.stderr}`);
}

let chaveDeTeste: KeyObject | null = null;

/** Chave privada RSA deste processo de teste (a mesma que o servidor usa depois de prepararBanco). */
export function chavePrivadaDeTeste(): KeyObject {
  chaveDeTeste ??= generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
  return chaveDeTeste;
}

/** Chave publica correspondente, em PEM (o que um atacante conhece). */
export function chavePublicaDeTestePem(): string {
  return createPublicKey(chavePrivadaDeTeste()).export({ type: 'spki', format: 'pem' }) as string;
}

/**
 * Assina como o servidor (RS256, com o kid da chave de teste): para forjar tokens "bem assinados"
 * e provar que a assinatura valida nao basta (o servidor ainda rele perfil/status do banco).
 */
export function assinarComoServidor(payload: Record<string, unknown>, opts: jwt.SignOptions = { expiresIn: '30m' }): string {
  return jwt.sign(payload, chavePrivadaDeTeste(), { algorithm: 'RS256', keyid: kidDe(createPublicKey(chavePrivadaDeTeste())), ...opts });
}

const HOSTS_LOCAIS = new Set(['localhost', '127.0.0.1', '::1', 'db']);

/** Aponta DATABASE_URL para um banco exclusivo deste arquivo de teste e o recria com o seed de contrato. */
export function prepararBanco(testFileUrl: string): void {
  configurarBancoDeTeste(testFileUrl);
  // migrate reset cria o banco se faltar, apaga tudo e reaplica as migrations (testa as migrations de verdade).
  npx('prisma migrate reset --force --skip-seed --skip-generate');
  usarPapelAplicacao();
  npx('tsx prisma/seed.ts');
}

/**
 * Papel de aplicacao dos testes (B38). E do servidor, nao do banco: todos os arquivos de teste
 * (e execucoes simultaneas com TEST_DB_PREFIXO) usam o mesmo nome e a mesma senha, para um nao
 * trocar a senha do outro no meio. Nome proprio, distinto do `baluarte_app` do Compose, para a
 * suite nunca mexer na senha do papel que a API local usa. So vale no Postgres local.
 */
export const PAPEL_APLICACAO_TESTE = { usuario: 'baluarte_app_teste', senha: 'senha-papel-app-somente-testes' };

/**
 * Como em producao (B38): DIRECT_URL fica com o dono (migrations, e quem precisa mexer no banco
 * por fora da aplicacao, via `prismaDono`), e DATABASE_URL passa ao papel de aplicacao, criado e
 * ajustado pelo scripts/papel-aplicacao.ts. A app, o seed e o Prisma dos testes conectam com ele:
 * permissao faltando aparece como erro em qualquer teste que use a rota.
 */
export function usarPapelAplicacao(): string {
  const url = new URL(process.env.DIRECT_URL!);
  url.username = PAPEL_APLICACAO_TESTE.usuario;
  url.password = PAPEL_APLICACAO_TESTE.senha;
  process.env.DATABASE_URL = url.toString();
  delete process.env.PAPEL_APLICACAO;
  npx('tsx scripts/papel-aplicacao.ts');
  return url.toString();
}

/**
 * Cliente Prisma com a credencial do DONO (DIRECT_URL), para o que a aplicacao nao pode fazer:
 * adulterar o AuditLog no teste de integridade, ligar/desligar trigger, simular papeis. Quem
 * chama desconecta no fim.
 */
export async function prismaDono() {
  const { PrismaClient } = await import('@prisma/client');
  return new PrismaClient({ datasourceUrl: process.env.DIRECT_URL });
}

/**
 * So aponta o ambiente para o banco exclusivo do arquivo (sem criar nem semear): quem precisa
 * montar o banco de outro jeito (ex.: o teste do backfill de uma migration) usa isto. Devolve a URL.
 */
export function configurarBancoDeTeste(testFileUrl: string): string {
  const nome = basename(fileURLToPath(testFileUrl)).replace(/\.test\.ts$/, '').replace(/[^a-z0-9]/gi, '_').toLowerCase();
  const base = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL;
  if (!base?.startsWith('postgres')) throw new Error('defina DATABASE_URL (ou TEST_DATABASE_URL) apontando para o Postgres local');
  const url = new URL(base);
  if (!HOSTS_LOCAIS.has(url.hostname))
    throw new Error(`os testes recriam bancos: recusando o servidor nao local "${url.hostname}" (use TEST_DATABASE_URL local)`);
  // TEST_DB_PREFIXO separa execucoes simultaneas (ex.: dois worktrees rodando a suite ao mesmo tempo).
  const prefixo = (process.env.TEST_DB_PREFIXO ?? '').replace(/[^a-z0-9_]/gi, '').toLowerCase();
  url.pathname = `/baluarte_test_${prefixo}${nome}`;
  // `localhost` no Windows resolve primeiro para ::1, e o Postgres do Compose escuta so em
  // 127.0.0.1: cada conexao NOVA esperava ~2 s pela volta ao IPv4 (medido: 2.044 ms de mediana
  // contra 14 ms com 127.0.0.1). Com o pool do Prisma abrindo conexoes sob demanda, a consulta
  // que precisava de uma conexao nova parava 2 s no meio do teste (o heartbeat de 200 ms do
  // reserva-heartbeat.test.ts perdia a validade de 1 s e a reserva era podada: o 400 no lugar do 429).
  if (url.hostname === 'localhost') url.hostname = '127.0.0.1';
  process.env.DATABASE_URL = url.toString();
  process.env.DIRECT_URL = url.toString();
  // W07: o JWT e RS256. Chave RSA gerada na hora, por processo de teste (nunca em disco);
  // `assinarComoServidor` assina com ela para forjar tokens "bem assinados". O JWT_SECRET
  // fica so para os testes da transicao HS256, que comeca desligada.
  process.env.JWT_PRIVATE_KEY = chavePrivadaDeTeste().export({ type: 'pkcs8', format: 'pem' }) as string;
  delete process.env.JWT_PRIVATE_KEY_FILE;
  delete process.env.JWT_CHAVES_PUBLICAS_ANTERIORES;
  delete process.env.JWT_HS256_ACEITAR_ATE;
  process.env.JWT_SECRET = 'segredo-somente-para-testes';
  process.env.NODE_ENV = 'test';
  // Com NODE_ENV=test os e-mails vao para a caixa em memoria (src/config/email.ts), nunca para SMTP.
  delete process.env.SMTP_HOST;
  // Nenhum teste fala com o SendGrid de verdade (W08): o teste do transporte aponta
  // SENDGRID_API_URL para um servidor local com uma chave falsa.
  delete process.env.SENDGRID_API_KEY;
  delete process.env.SENDGRID_API_URL;
  // Nenhum teste consulta o VirusTotal de verdade: quem testa a segunda opiniao (B20) aponta
  // VIRUSTOTAL_API_URL para um servidor local e define uma chave falsa.
  delete process.env.VIRUSTOTAL_API_KEY;
  delete process.env.VIRUSTOTAL_API_URL;
  process.env.FRONTEND_URL = 'http://localhost:5173';
  // Sem proxy na frente da API nos testes (req.ip = socket); quem testa TRUST_PROXY define depois.
  delete process.env.TRUST_PROXY;
  // B39: sem exigir o cabecalho do Tailscale Funnel; tests/exigir-funnel.test.ts liga depois.
  delete process.env.EXIGIR_FUNNEL;
  // B14: nada de rede real nos testes. As bases de vulnerabilidades apontam para uma porta local
  // sem servidor (quem testa o cruzamento sobe um OSV/NVD falso e troca estas URLs); sem chave
  // do NVD; o cruzamento automatico ja fica desligado com NODE_ENV=test.
  process.env.OSV_API_URL = 'http://127.0.0.1:9';
  process.env.NVD_API_URL = 'http://127.0.0.1:9';
  delete process.env.NVD_API_KEY;
  delete process.env.CRUZAMENTO_AUTOMATICO;
  // DT36: teto de producao do relatorio; quem testa o teto baixa a variavel no proprio teste.
  delete process.env.RELATORIO_TETO_ACHADOS;
  // Allowlist OFF por padrao nos testes: a trava de dominio da campanha vale (contrato N2 AT1);
  // quem testa o flag (campanha-allowlist.test.ts) o liga/desliga por conta.
  delete process.env.CAMPANHA_SEM_TRAVA_DOMINIO;
  return url.toString();
}

/** Roda `npx <args>` (falha com a saida do comando). */
export function rodarNpx(args: string): void {
  npx(args);
}

let server: Server | null = null;
let base = '';

/** Sobe a app numa porta efemera; `chamar` passa a apontar para ela. */
/** Sobe o app com as mesmas opcoes de producao (config/servidorHttp.ts). */
export async function iniciarServidor(app: Express): Promise<string> {
  const { escutar } = await import('../src/config/servidorHttp.js');
  server = await escutar(app, 0, '127.0.0.1');
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  return base;
}

export function encerrarServidor(): Promise<void> {
  return new Promise((resolve) => {
    if (!server) return resolve();
    server.close(() => resolve());
    server = null;
  });
}

export function urlBase(): string {
  return base;
}

export type Resposta = { status: number; body: any; headers: Headers };

export interface OpcoesChamada {
  body?: unknown;
  token?: string;
  /** Cabecalhos extras (ex.: Origin, Content-Type diferente). */
  headers?: Record<string, string>;
  /** Corpo bruto (string) — para JSON malformado ou outros tipos de conteudo. */
  raw?: string;
}

export async function chamar(method: string, path: string, opts: OpcoesChamada = {}): Promise<Resposta> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}),
    ...(opts.headers ?? {}),
  };
  const body = opts.raw !== undefined ? opts.raw : opts.body === undefined ? undefined : JSON.stringify(opts.body);
  const res = await fetch(base + path, { method, headers, body });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, body: json, headers: res.headers };
}

export async function login(email: string, senha: string): Promise<string> {
  const r = await chamar('POST', '/login', { body: { email, senha } });
  assert.equal(r.status, 200, `login de ${email} falhou: ${JSON.stringify(r.body)}`);
  return r.body.dados.token as string;
}

export function esperaErro(r: Resposta, status: number, codigo: string): void {
  assert.equal(r.status, status, `esperava ${status} ${codigo}, veio ${r.status} ${JSON.stringify(r.body)}`);
  assert.equal(r.body.status, 'erro');
  assert.equal(r.body.codigoErro, codigo);
}

let seq = 0;
export function emailUnico(prefixo: string): string {
  seq += 1;
  return `${prefixo}.${Date.now()}.${seq}@empresa.com`;
}

type Perfil = 'Administrador' | 'Analista' | 'Colaborador';

/**
 * Token do link mais recente enviado a um e-mail (caixa de saida em memoria). Filtra pela
 * rota do link: 'definir-senha' (convite) ou 'reset-password' (redefinicao).
 */
export async function tokenDoEmail(email: string, rota?: 'definir-senha' | 'reset-password' | 'aulas/confirmar'): Promise<string | null> {
  const { caixaDeSaida } = await import('../src/config/email.js');
  const padrao = new RegExp(`/(${rota ?? 'definir-senha|reset-password|aulas/confirmar'})\\?token=([0-9a-f]{64})`);
  for (let i = caixaDeSaida.length - 1; i >= 0; i--) {
    const m = caixaDeSaida[i].para.toLowerCase() === email.toLowerCase() ? caixaDeSaida[i].texto.match(padrao) : null;
    if (m) return m[2];
  }
  return null;
}

/** Cria um usuario pelo contrato e para no convite: status Pendente, sem senha utilizavel. */
export async function criarUsuarioPendente(
  token: string,
  perfil: Perfil,
  prefixo = 'teste',
): Promise<{ id: string; email: string; convite: string }> {
  const email = emailUnico(prefixo);
  const r = await chamar('POST', '/users', { token, body: { nome: `Usuário ${prefixo}`, email, perfil } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const convite = await tokenDoEmail(email, 'definir-senha');
  assert.ok(convite, `esperava o e-mail de convite para ${email}`);
  return { id: r.body.dados.idUsuario as string, email, convite };
}

/**
 * Registra a ciencia do aviso de monitoramento (VERSAO_AVISO em vigor) direto no banco, sem
 * passar pela rota: nao gera LOGIN nem REGISTRAR_CIENCIA_MONITORAMENTO na trilha de auditoria
 * dos outros testes. Sem ela, o gate exigeCienciaAviso responde 403 CIENCIA_AVISO_PENDENTE.
 */
export async function registrarCienciaNoBanco(id: string): Promise<void> {
  const { prisma } = await import('../src/config/db.js');
  const { VERSAO_AVISO } = await import('../src/models/avisoMonitoramento.model.js');
  await prisma.monitoringAcknowledgement.createMany({ data: [{ userId: id, versao: VERSAO_AVISO }], skipDuplicates: true });
}

/**
 * Cria um usuario pelo contrato e aceita o convite com SENHA_CONTA (status Ativo). Por padrao
 * a conta ja sai com a ciencia do aviso de monitoramento em vigor (gate exigeCienciaAviso);
 * `{ cienciaAviso: false }` deixa sem ciencia. Lembrete: conta com ciencia nao e excluida pela
 * API (409 USUARIO_COM_CIENCIA); teste que precisa excluir usa `{ cienciaAviso: false }`.
 */
export async function criarUsuario(
  token: string,
  perfil: Perfil,
  prefixo = 'teste',
  opcoes: { cienciaAviso?: boolean } = {},
): Promise<{ id: string; email: string }> {
  const { id, email, convite } = await criarUsuarioPendente(token, perfil, prefixo);
  const r = await chamar('POST', '/auth/reset-password/confirm', { body: { token: convite, novaSenha: SENHA_CONTA } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  if (opcoes.cienciaAviso !== false) await registrarCienciaNoBanco(id);
  return { id, email };
}

export type Download = { status: number; headers: Headers; corpo: Buffer; body: any };

/** GET de um arquivo (ex.: o relatorio em PDF): corpo em bytes; em erro, o envelope JSON em `body`. */
export async function baixar(path: string, token?: string): Promise<Download> {
  const res = await fetch(base + path, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  const corpo = Buffer.from(await res.arrayBuffer());
  let body: any = {};
  if ((res.headers.get('content-type') ?? '').includes('application/json')) body = JSON.parse(corpo.toString('utf8'));
  return { status: res.status, headers: res.headers, corpo, body };
}

/**
 * Conta Aluno pelo cadastro aberto das aulas (#12): cadastra, confirma o e-mail pelo link (criando
 * a senha SENHA_CONTA) e entra. Devolve o id, o e-mail e o token da sessao.
 */
export async function criarAluno(prefixo = 'aluno'): Promise<{ id: string; email: string; token: string }> {
  const email = emailUnico(prefixo);
  const r = await chamar('POST', '/aulas/cadastro', { body: { nome: `Aluno ${prefixo}`, email } });
  assert.equal(r.status, 202, JSON.stringify(r.body));
  const link = await tokenDoEmail(email, 'aulas/confirmar');
  assert.ok(link, `esperava o e-mail de confirmação para ${email}`);
  const c = await chamar('POST', '/auth/reset-password/confirm', { body: { token: link, novaSenha: SENHA_CONTA } });
  assert.equal(c.status, 200, JSON.stringify(c.body));
  const token = await login(email, SENHA_CONTA);
  const me = await chamar('GET', '/me', { token });
  assert.equal(me.status, 200, JSON.stringify(me.body));
  return { id: me.body.dados.id as string, email, token };
}
