import { HttpError } from '@/lib/errors';
import { userFromToken } from '@/lib/jwt';
import { MOCK_CREDENTIALS } from '@/mocks/data';
import type { Aula, AulaInput, AulasApi, ContaAulas, LinkConfirmacao } from '@/services/aulas';

// Servidor simulado da área de aulas (#12), só em memória, espelhando as regras do backend:
// cadastro aberto sempre Aluno e pendente até a confirmação, resposta igual para e-mail novo ou
// já cadastrado, gestão só do Administrador, URL do vídeo canônica e progresso por conta.
// No modo mock nenhum e-mail sai: o cadastro devolve `demoToken`, o link que chegaria na caixa.

const MSG_CADASTRO =
  'Se o e-mail puder ser cadastrado, você receberá em instantes um link para confirmar o endereço e criar sua senha.';

/** Conta de demonstração da área de aulas no modo mock. */
export const MOCK_ALUNO = { email: 'aluno@baluarte.test', senha: 'Aluno@123' };

interface ContaMock extends ContaAulas {
  senha: string | null;
  pendente: boolean;
}

const INTERNOS: Record<string, string> = {
  'u-000': 'Administrador',
  'u-001': 'Analista',
  'u-002': 'Colaborador',
};

const YT = (id: string) => ({
  tipo: 'youtube' as const,
  url: `https://www.youtube-nocookie.com/embed/${id}`,
});
const FONTE = (titulo: string, slug: string) =>
  `Vídeo "${titulo}", projeto Cidadão na Rede, NIC.br (https://cidadaonarede.nic.br/pt/videos/${slug})`;

function aulasIniciais(): Omit<Aula, 'concluida' | 'concluidaEm'>[] {
  return [
    {
      id: 'aula-exemplo-1',
      titulo: 'Links desconhecidos: pare antes de clicar',
      descricao:
        'O phishing chega fingindo ser alguém de confiança para você clicar com pressa. Confira o remetente e o endereço do link; na dúvida, abra o site oficial digitando o endereço.',
      video: YT('KoimlJYKiHE'),
      fonte: FONTE('Não clique em links desconhecidos', 'nao-clique-em-links-desconhecidos'),
      ordem: 1,
    },
    {
      id: 'aula-exemplo-2',
      titulo: 'Senhas seguras',
      descricao:
        'Senhas longas, fáceis de lembrar e difíceis de adivinhar. Nunca conte a sua senha a ninguém e ligue a verificação em duas etapas.',
      video: YT('WCtw4hBC1F4'),
      fonte: FONTE('Senhas seguras', 'senhas-seguras'),
      ordem: 2,
    },
    {
      id: 'aula-exemplo-3',
      titulo: 'Uma senha para cada conta',
      descricao:
        'Senha repetida transforma um vazamento em vários. Use uma senha diferente por conta e um gerenciador de senhas.',
      video: YT('Ca4lgeJllAA'),
      fonte: FONTE('Senhas variadas', 'senhas-variadas'),
      ordem: 3,
    },
    {
      id: 'aula-exemplo-4',
      titulo: 'Cuide do seu e-mail',
      descricao:
        'O e-mail recupera as outras contas: proteja-o com senha exclusiva, verificação em duas etapas e revise as regras de encaminhamento.',
      video: YT('KCU8zw2VWuA'),
      fonte: FONTE('Cuide de seu e-mail', 'cuide-de-seu-e-mail'),
      ordem: 4,
    },
  ];
}

const estado = {
  aulas: aulasIniciais(),
  contas: new Map<string, ContaMock>(),
  tokens: new Map<string, string>(), // token -> id da conta
  links: new Map<string, string>(), // token de confirmação -> e-mail
  progresso: new Map<string, string>(), // `${conta}:${aula}` -> instante
  seq: 0,
};

function semear() {
  estado.contas.set(MOCK_ALUNO.email, {
    id: 'aluno-demo',
    nome: 'Aluno de demonstração',
    email: MOCK_ALUNO.email,
    perfil: 'Aluno',
    senha: MOCK_ALUNO.senha,
    pendente: false,
  });
  for (const c of MOCK_CREDENTIALS) {
    estado.contas.set(c.email, {
      id: c.userId,
      nome: c.email.split('@')[0],
      email: c.email,
      perfil: INTERNOS[c.userId] ?? 'Colaborador',
      senha: c.password,
      pendente: false,
    });
  }
}
semear();

/** Volta ao estado inicial (testes). */
export function reiniciarAulasMock(): void {
  estado.aulas = aulasIniciais();
  estado.contas.clear();
  estado.tokens.clear();
  estado.links.clear();
  estado.progresso.clear();
  semear();
}

const novoId = (p: string) => `${p}-${Date.now().toString(36)}-${++estado.seq}`;

function contaDoToken(token: string): ContaMock {
  // Token da área de aulas ou, para quem já está logado no painel (mock), o token do painel.
  const id = estado.tokens.get(token) ?? userFromToken(token)?.id;
  const conta = [...estado.contas.values()].find((c) => c.id === id);
  if (!conta) throw new HttpError(401, 'TOKEN_INVALIDO', 'Token inválido');
  return conta;
}

function exigirAdmin(token: string): ContaMock {
  const c = contaDoToken(token);
  if (c.perfil !== 'Administrador')
    throw new HttpError(403, 'PERFIL_SEM_PERMISSAO', 'Acesso negado para o seu perfil');
  return c;
}

function comProgresso(contaId: string, a: Omit<Aula, 'concluida' | 'concluidaEm'>): Aula {
  const quando = estado.progresso.get(`${contaId}:${a.id}`) ?? null;
  return { ...a, concluida: quando !== null, concluidaEm: quando };
}

/** Espelho de `lerVideo` do backend (models/aula.model.ts), no essencial. */
export function videoDaUrl(bruta: string): Aula['video'] | null {
  let u: URL;
  try {
    u = new URL(bruta.trim());
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || u.username || u.port) return null;
  const partes = u.pathname.split('/').filter(Boolean);
  const host = u.hostname.toLowerCase();
  const idYt = /^[A-Za-z0-9_-]{11}$/;
  if (/^(www\.|m\.)?youtube(-nocookie)?\.com$/.test(host)) {
    const id =
      partes[0] === 'watch'
        ? u.searchParams.get('v')
        : ['embed', 'shorts'].includes(partes[0])
          ? partes[1]
          : null;
    return id && idYt.test(id) ? YT(id) : null;
  }
  if (host === 'youtu.be') return partes.length === 1 && idYt.test(partes[0]) ? YT(partes[0]) : null;
  if (/^(www\.|player\.)?vimeo\.com$/.test(host)) {
    const id = host === 'player.vimeo.com' ? (partes[0] === 'video' ? partes[1] : null) : partes[0];
    return id && /^\d{1,12}$/.test(id) && partes.length <= 2
      ? { tipo: 'vimeo', url: `https://player.vimeo.com/video/${id}` }
      : null;
  }
  if (/\.(mp4|webm)$/i.test(u.pathname) && !u.search && !u.hash)
    return { tipo: 'arquivo', url: u.toString() };
  return null;
}

function validar(input: Partial<AulaInput>, parcial: boolean) {
  const vazio = (v: unknown) => typeof v !== 'string' || !v.trim();
  if ((!parcial || input.titulo !== undefined) && vazio(input.titulo))
    throw new HttpError(400, 'TITULO_OBRIGATORIO', 'Título é obrigatório');
  if ((!parcial || input.descricao !== undefined) && vazio(input.descricao))
    throw new HttpError(400, 'DESCRICAO_OBRIGATORIA', 'Descrição é obrigatória');
  if ((!parcial || input.videoUrl !== undefined) && !videoDaUrl(String(input.videoUrl ?? '')))
    throw new HttpError(
      400,
      'VIDEO_INVALIDO',
      'URL do vídeo inválida: use um link https do YouTube, do Vimeo ou de um arquivo .mp4/.webm',
    );
  if (
    (!parcial || input.ordem !== undefined) &&
    !(Number.isInteger(input.ordem) && input.ordem! >= 1 && input.ordem! <= 10000)
  )
    throw new HttpError(400, 'ORDEM_INVALIDA', 'Ordem deve ser um inteiro de 1 a 10000');
}

const ordenar = (
  a: { ordem: number; titulo: string; id: string },
  b: { ordem: number; titulo: string; id: string },
) => a.ordem - b.ordem || a.titulo.localeCompare(b.titulo) || a.id.localeCompare(b.id);

const espera = () => new Promise((r) => setTimeout(r, 0));

export const aulasApiMock: AulasApi = {
  async entrar(email, senha) {
    await espera();
    const conta = estado.contas.get(email.trim().toLowerCase());
    if (!conta || conta.pendente || conta.senha !== senha)
      throw new HttpError(401, 'CREDENCIAIS_INVALIDAS', 'E-mail ou senha inválidos');
    const token = novoId('tk');
    estado.tokens.set(token, conta.id);
    return { token, conta: { id: conta.id, nome: conta.nome, email: conta.email, perfil: conta.perfil } };
  },
  async conta(token) {
    await espera();
    const c = contaDoToken(token);
    return { id: c.id, nome: c.nome, email: c.email, perfil: c.perfil };
  },
  async sair(token) {
    estado.tokens.delete(token);
  },
  async cadastrar(nome, email) {
    await espera();
    if (!nome.trim()) throw new HttpError(400, 'NOME_OBRIGATORIO', 'Nome é obrigatório');
    const e = email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e))
      throw new HttpError(400, 'EMAIL_INVALIDO', 'Formato de e-mail inválido');
    let conta = estado.contas.get(e);
    if (!conta) {
      conta = {
        id: novoId('aluno'),
        nome: nome.trim(),
        email: e,
        perfil: 'Aluno',
        senha: null,
        pendente: true,
      };
      estado.contas.set(e, conta);
    }
    if (conta.perfil !== 'Aluno' || !conta.pendente) return { mensagem: MSG_CADASTRO };
    const link = novoId('link');
    estado.links.set(link, e);
    return { mensagem: MSG_CADASTRO, demoToken: link };
  },
  async verificarLink(token): Promise<LinkConfirmacao> {
    await espera();
    const e = estado.links.get(token);
    const conta = e ? estado.contas.get(e) : undefined;
    if (!conta) throw new HttpError(400, 'TOKEN_RESET_INVALIDO', 'Token inválido ou expirado');
    return {
      nome: conta.nome,
      email: conta.email,
      expiraEm: new Date(Date.now() + 86_400_000).toISOString(),
    };
  },
  async confirmar(token, senha) {
    await espera();
    const e = estado.links.get(token);
    const conta = e ? estado.contas.get(e) : undefined;
    if (!conta) throw new HttpError(400, 'TOKEN_RESET_INVALIDO', 'Token inválido ou expirado');
    conta.senha = senha;
    conta.pendente = false;
    estado.links.delete(token);
  },
  async listar(token) {
    await espera();
    const c = contaDoToken(token);
    const aulas = [...estado.aulas].sort(ordenar).map((a) => comProgresso(c.id, a));
    return { aulas, concluidas: aulas.filter((a) => a.concluida).length };
  },
  async concluir(token, id, concluida) {
    await espera();
    const c = contaDoToken(token);
    const aula = estado.aulas.find((a) => a.id === id);
    if (!aula) throw new HttpError(404, 'AULA_NAO_ENCONTRADA', 'Aula não encontrada');
    const chave = `${c.id}:${id}`;
    if (concluida && !estado.progresso.has(chave)) estado.progresso.set(chave, new Date().toISOString());
    if (!concluida) estado.progresso.delete(chave);
    return comProgresso(c.id, aula);
  },
  async criar(token, input) {
    await espera();
    const c = exigirAdmin(token);
    validar(input, false);
    const aula = {
      id: novoId('aula'),
      titulo: input.titulo.trim(),
      descricao: input.descricao.trim(),
      video: videoDaUrl(input.videoUrl)!,
      fonte: input.fonte?.trim() || null,
      ordem: input.ordem,
    };
    estado.aulas.push(aula);
    return comProgresso(c.id, aula);
  },
  async atualizar(token, id, input) {
    await espera();
    const c = exigirAdmin(token);
    validar(input, true);
    const aula = estado.aulas.find((a) => a.id === id);
    if (!aula) throw new HttpError(404, 'AULA_NAO_ENCONTRADA', 'Aula não encontrada');
    if (input.titulo !== undefined) aula.titulo = input.titulo.trim();
    if (input.descricao !== undefined) aula.descricao = input.descricao.trim();
    if (input.videoUrl !== undefined) aula.video = videoDaUrl(input.videoUrl)!;
    if (input.ordem !== undefined) aula.ordem = input.ordem;
    if (input.fonte !== undefined) aula.fonte = input.fonte?.trim() || null;
    return comProgresso(c.id, aula);
  },
  async excluir(token, id) {
    await espera();
    exigirAdmin(token);
    const antes = estado.aulas.length;
    estado.aulas = estado.aulas.filter((a) => a.id !== id);
    if (estado.aulas.length === antes) throw new HttpError(404, 'AULA_NAO_ENCONTRADA', 'Aula não encontrada');
    for (const k of [...estado.progresso.keys()]) if (k.endsWith(`:${id}`)) estado.progresso.delete(k);
  },
};
