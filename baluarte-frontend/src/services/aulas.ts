import axios, { type AxiosError, type AxiosRequestConfig } from 'axios';
import { API_BASE_URL, USE_MOCKS } from '@/services/api';
import { HttpError } from '@/lib/errors';
import { tokenStorage } from '@/lib/storage';

// Plataforma pública de videoaulas (#12). Módulo separado do resto do frontend de propósito:
//  - cliente HTTP próprio, sem os interceptores do sistema (um 401/403 aqui não derruba a sessão
//    do painel nem leva ao aviso de monitoramento);
//  - sessão própria (`baluarte.aulas.token`) para a conta Aluno do cadastro aberto, que nunca
//    entra no storage do painel. Quem já está logado no painel usa o token do painel aqui.
//  - o perfil vem sempre do servidor (GET /me), nunca do token guardado.

export type TipoVideo = 'youtube' | 'vimeo' | 'arquivo';

export interface Aula {
  id: string;
  titulo: string;
  descricao: string;
  video: { tipo: TipoVideo; url: string };
  fonte: string | null;
  ordem: number;
  concluida: boolean;
  concluidaEm: string | null;
}

export interface AulaInput {
  titulo: string;
  descricao: string;
  videoUrl: string;
  ordem: number;
  fonte: string | null;
}

export interface ContaAulas {
  id: string;
  nome: string;
  email: string;
  perfil: string;
}

export interface LinkConfirmacao {
  nome: string;
  email: string;
  expiraEm: string;
}

export interface AulasApi {
  entrar(email: string, senha: string): Promise<{ token: string; conta: ContaAulas }>;
  conta(token: string): Promise<ContaAulas>;
  sair(token: string): Promise<void>;
  cadastrar(nome: string, email: string): Promise<{ mensagem: string; demoToken?: string }>;
  verificarLink(token: string): Promise<LinkConfirmacao>;
  confirmar(token: string, senha: string): Promise<void>;
  listar(token: string): Promise<{ aulas: Aula[]; concluidas: number }>;
  concluir(token: string, id: string, concluida: boolean): Promise<Aula>;
  criar(token: string, input: AulaInput): Promise<Aula>;
  atualizar(token: string, id: string, input: Partial<AulaInput>): Promise<Aula>;
  excluir(token: string, id: string): Promise<void>;
}

/** Perfis internos: quem é do painel volta para ele; o Aluno fica só nas aulas. */
export const PERFIL_ALUNO = 'Aluno';
export const ehAdministrador = (c: ContaAulas | null) => c?.perfil === 'Administrador';

// ---- Sessão própria -----------------------------------------------------------

const CHAVE_TOKEN = 'baluarte.aulas.token';

function armazenamento(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

export const sessaoAulas = {
  /** Token da área de aulas; sem ele, o do painel (perfis internos já logados). */
  token(): string | null {
    return armazenamento()?.getItem(CHAVE_TOKEN) ?? tokenStorage.get();
  },
  /** O token é da sessão própria das aulas (e não emprestado do painel). */
  propria(): boolean {
    return !!armazenamento()?.getItem(CHAVE_TOKEN);
  },
  guardar(token: string): void {
    armazenamento()?.setItem(CHAVE_TOKEN, token);
  },
  limpar(): void {
    armazenamento()?.removeItem(CHAVE_TOKEN);
  },
};

// ---- Implementação real -------------------------------------------------------

export const clienteAulas = axios.create({
  baseURL: API_BASE_URL,
  timeout: 30_000,
  headers: { 'Content-Type': 'application/json' },
});

type Envelope<T> = { dados?: T; mensagem?: string; resumo?: Record<string, unknown> };

async function chamar<T>(config: AxiosRequestConfig, token?: string): Promise<Envelope<T>> {
  try {
    const r = await clienteAulas.request<Envelope<T>>({
      ...config,
      headers: { ...(config.headers ?? {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    });
    return r.data;
  } catch (e) {
    const err = e as AxiosError<{ mensagem?: string; codigoErro?: string }>;
    if (err.response) {
      throw new HttpError(
        err.response.status,
        err.response.data?.codigoErro ?? `HTTP_${err.response.status}`,
        err.response.data?.mensagem ?? `Erro ${err.response.status}`,
      );
    }
    throw new HttpError(0, 'REDE', 'Não foi possível conectar à API.');
  }
}

type ContaBackend = { id: string; nome: string; email: string; perfil: string };
const paraConta = (c: ContaBackend): ContaAulas => ({
  id: c.id,
  nome: c.nome,
  email: c.email,
  perfil: c.perfil,
});

export const aulasApiReal: AulasApi = {
  async entrar(email, senha) {
    const login = await chamar<{ token: string }>({
      method: 'POST',
      url: '/login',
      data: { email: email.trim(), senha },
    });
    const token = login.dados!.token;
    return { token, conta: await this.conta(token) };
  },
  async conta(token) {
    return paraConta((await chamar<ContaBackend>({ method: 'GET', url: '/me' }, token)).dados!);
  },
  async sair(token) {
    await chamar({ method: 'POST', url: '/auth/logout' }, token);
  },
  async cadastrar(nome, email) {
    const r = await chamar({
      method: 'POST',
      url: '/aulas/cadastro',
      data: { nome: nome.trim(), email: email.trim() },
    });
    return { mensagem: r.mensagem ?? '' };
  },
  async verificarLink(token) {
    const r = await chamar<LinkConfirmacao>({ method: 'POST', url: '/auth/link/verificar', data: { token } });
    return r.dados!;
  },
  async confirmar(token, senha) {
    await chamar({ method: 'POST', url: '/auth/reset-password/confirm', data: { token, novaSenha: senha } });
  },
  async listar(token) {
    const r = await chamar<Aula[]>({ method: 'GET', url: '/aulas' }, token);
    return { aulas: r.dados ?? [], concluidas: Number(r.resumo?.concluidas ?? 0) };
  },
  async concluir(token, id, concluida) {
    const r = await chamar<Aula>(
      { method: concluida ? 'POST' : 'DELETE', url: `/aulas/${encodeURIComponent(id)}/concluir` },
      token,
    );
    return r.dados!;
  },
  async criar(token, input) {
    return (await chamar<Aula>({ method: 'POST', url: '/aulas', data: input }, token)).dados!;
  },
  async atualizar(token, id, input) {
    return (
      await chamar<Aula>({ method: 'PATCH', url: `/aulas/${encodeURIComponent(id)}`, data: input }, token)
    ).dados!;
  },
  async excluir(token, id) {
    await chamar({ method: 'DELETE', url: `/aulas/${encodeURIComponent(id)}` }, token);
  },
};

const implementacao: Promise<AulasApi> = USE_MOCKS
  ? import('@/mocks/aulas').then((m) => m.aulasApiMock)
  : Promise.resolve(aulasApiReal);

/** API da área de aulas usada pelas telas (mock ou real, como a do painel). */
export const aulasApi: AulasApi = new Proxy({} as AulasApi, {
  get(_alvo, prop) {
    return async (...args: unknown[]) => {
      const impl = await implementacao;
      const fn = impl[prop as keyof AulasApi] as unknown as (...a: unknown[]) => Promise<unknown>;
      return fn.apply(impl, args);
    };
  },
});
