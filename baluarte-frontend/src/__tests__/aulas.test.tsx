import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AxiosError, type AxiosAdapter, type InternalAxiosRequestConfig } from 'axios';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildMockToken } from '@/lib/jwt';
import { HttpError } from '@/lib/errors';
import { tokenStorage } from '@/lib/storage';
import { aulasApiMock, MOCK_ALUNO, reiniciarAulasMock, videoDaUrl } from '@/mocks/aulas';
import { aulasApiReal, clienteAulas, sessaoAulas, type Aula } from '@/services/aulas';
import { httpClient, realApi } from '@/services/api';
import AulasLayout from '@/pages/Aulas/AulasLayout';
import AulasPage, { VideoAula } from '@/pages/Aulas/AulasPage';
import { AulasCadastroPage, AulasConfirmarPage, AulasEntrarPage } from '@/pages/Aulas/AulasAcessoPages';

// #12 — área pública de videoaulas: cadastro aberto com confirmação, entrada com sessão própria,
// player só com URL canônica, progresso e a gestão do Administrador. Mais a recusa da conta Aluno
// no login do painel e o cliente real da área.

function renderAulas(caminho: string) {
  return render(
    <MemoryRouter initialEntries={[caminho]}>
      <Routes>
        <Route element={<AulasLayout />}>
          <Route path="/aulas" element={<AulasPage />} />
          <Route path="/aulas/entrar" element={<AulasEntrarPage />} />
          <Route path="/aulas/cadastro" element={<AulasCadastroPage />} />
          <Route path="/aulas/confirmar" element={<AulasConfirmarPage />} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
}

async function entrarComoAluno() {
  const { token } = await aulasApiMock.entrar(MOCK_ALUNO.email, MOCK_ALUNO.senha);
  sessaoAulas.guardar(token);
  return token;
}

beforeEach(() => reiniciarAulasMock());

describe('cadastro aberto e confirmação', () => {
  it('cadastra, mostra a mensagem genérica, confirma pelo link criando a senha e entra', async () => {
    const user = userEvent.setup();
    renderAulas('/aulas/cadastro');
    await user.type(await screen.findByLabelText(/Nome/), 'Maria');
    await user.type(screen.getByLabelText(/E-mail/), 'maria@exemplo.com');
    await user.click(screen.getByRole('button', { name: 'Cadastrar' }));
    expect(await screen.findByRole('status')).toHaveTextContent(/Se o e-mail puder ser cadastrado/);
    const link = screen.getByRole('link', { name: 'Confirmar e criar senha' });
    const token = new URL(link.getAttribute('href')!, 'http://x').searchParams.get('token')!;

    renderAulas(`/aulas/confirmar?token=${token}`);
    expect(await screen.findByText(/Confirme o e-mail maria@exemplo.com/)).toBeInTheDocument();
    await user.type(screen.getByLabelText(/^Senha/), 'fraca');
    await user.type(screen.getByLabelText(/Repita a senha/), 'outra');
    await user.click(screen.getByRole('button', { name: 'Confirmar e criar senha' }));
    expect(await screen.findByText(/no mínimo 8 caracteres/)).toBeInTheDocument();
    expect(screen.getByText('As senhas não conferem')).toBeInTheDocument();
    await user.clear(screen.getByLabelText(/^Senha/));
    await user.type(screen.getByLabelText(/^Senha/), 'Maria@2026');
    await user.clear(screen.getByLabelText(/Repita a senha/));
    await user.type(screen.getByLabelText(/Repita a senha/), 'Maria@2026');
    await user.click(screen.getByRole('button', { name: 'Confirmar e criar senha' }));
    expect(await screen.findByText('E-mail confirmado')).toBeInTheDocument();
    await expect(aulasApiMock.entrar('maria@exemplo.com', 'Maria@2026')).resolves.toMatchObject({
      conta: { perfil: 'Aluno' },
    });
  });

  it('link inválido ou ausente pede um link novo', async () => {
    renderAulas('/aulas/confirmar?token=nao-existe');
    expect(await screen.findByText('Link inválido ou expirado')).toBeInTheDocument();
    renderAulas('/aulas/confirmar');
    expect(screen.getAllByText('Link inválido ou expirado').length).toBeGreaterThan(0);
  });

  it('valida nome e e-mail antes de enviar', async () => {
    const user = userEvent.setup();
    renderAulas('/aulas/cadastro');
    await user.type(await screen.findByLabelText(/E-mail/), 'sem-arroba');
    await user.click(screen.getByRole('button', { name: 'Cadastrar' }));
    expect(await screen.findByText('Nome é obrigatório')).toBeInTheDocument();
    expect(screen.getByText('Formato de e-mail inválido')).toBeInTheDocument();
  });

  it('e-mail de conta já existente recebe a mesma mensagem e nenhum link', async () => {
    const r = await aulasApiMock.cadastrar('X', MOCK_ALUNO.email);
    expect(r.mensagem).toMatch(/Se o e-mail puder ser cadastrado/);
    expect(r.demoToken).toBeUndefined();
    expect((await aulasApiMock.cadastrar('X', 'admin@empresa.com')).demoToken).toBeUndefined();
  });
});

describe('entrada e curso', () => {
  it('sem sessão, /aulas leva à entrada', async () => {
    renderAulas('/aulas');
    expect(await screen.findByRole('heading', { name: 'Entrar nas aulas' })).toBeInTheDocument();
  });

  it('senha errada mostra o erro; certa abre o curso com o player e a fonte', async () => {
    const user = userEvent.setup();
    renderAulas('/aulas/entrar');
    await user.type(await screen.findByLabelText(/E-mail/), MOCK_ALUNO.email);
    await user.type(screen.getByLabelText(/Senha/), 'errada');
    await user.click(screen.getByRole('button', { name: 'Entrar' }));
    expect(await screen.findByText('E-mail ou senha inválidos')).toBeInTheDocument();
    await user.clear(screen.getByLabelText(/Senha/));
    await user.type(screen.getByLabelText(/Senha/), MOCK_ALUNO.senha);
    await user.click(screen.getByRole('button', { name: 'Entrar' }));
    expect(await screen.findByRole('heading', { name: 'Aulas de segurança' })).toBeInTheDocument();
    const iframe = screen.getByTitle('Vídeo: Links desconhecidos: pare antes de clicar');
    expect(iframe).toHaveAttribute('src', 'https://www.youtube-nocookie.com/embed/KoimlJYKiHE');
    expect(iframe).toHaveAttribute('sandbox', 'allow-scripts allow-same-origin allow-presentation');
    expect(screen.getByText(/Fonte: .*NIC\.br/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Nova aula' })).not.toBeInTheDocument();
    expect(sessaoAulas.propria()).toBe(true);
    expect(tokenStorage.get()).toBeNull();
  });

  it('marca e desmarca a conclusão e troca de aula pela lista', async () => {
    await entrarComoAluno();
    const user = userEvent.setup();
    renderAulas('/aulas');
    await user.click(await screen.findByRole('button', { name: 'Marcar como concluída' }));
    expect(await screen.findByText('1 de 4 aulas concluídas')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Desmarcar conclusão' }));
    expect(await screen.findByText('0 de 4 aulas concluídas')).toBeInTheDocument();
    const lista = screen.getByRole('navigation', { name: 'Aulas do curso' });
    await user.click(within(lista).getByRole('button', { name: /Senhas seguras/ }));
    expect(screen.getByRole('heading', { name: '2. Senhas seguras' })).toBeInTheDocument();
    expect(within(lista).getByRole('button', { name: /Senhas seguras/ })).toHaveAttribute(
      'aria-current',
      'true',
    );
  });

  it('sair encerra a sessão própria e volta à entrada', async () => {
    await entrarComoAluno();
    const user = userEvent.setup();
    renderAulas('/aulas');
    await user.click(await screen.findByRole('button', { name: 'Sair' }));
    expect(await screen.findByRole('heading', { name: 'Entrar nas aulas' })).toBeInTheDocument();
    expect(sessaoAulas.propria()).toBe(false);
  });

  it('token guardado que o servidor recusa é descartado', async () => {
    sessaoAulas.guardar('token-velho');
    renderAulas('/aulas');
    expect(await screen.findByRole('heading', { name: 'Entrar nas aulas' })).toBeInTheDocument();
    expect(sessaoAulas.propria()).toBe(false);
  });
});

describe('gestão pelo Administrador (sessão do painel)', () => {
  function sessaoDoPainelComoAdmin() {
    tokenStorage.set(
      buildMockToken({ sub: 'u-000', email: 'admin@empresa.com', name: 'Admin', role: 'admin' }),
    );
  }

  it('cria (com erro de URL antes), edita e exclui uma aula', async () => {
    sessaoDoPainelComoAdmin();
    const confirmar = vi.spyOn(window, 'confirm').mockReturnValue(true);
    const user = userEvent.setup();
    renderAulas('/aulas');
    await user.click(await screen.findByRole('button', { name: 'Nova aula' }));
    const form = screen.getByRole('form', { name: 'Nova aula' });
    await user.type(within(form).getByLabelText(/Título/), 'Aula do Leo');
    await user.type(within(form).getByLabelText(/Descrição/), 'Texto');
    await user.type(within(form).getByLabelText(/URL do vídeo/), 'https://evil.example.com/x');
    await user.click(within(form).getByRole('button', { name: 'Salvar aula' }));
    expect(await within(form).findByText(/URL do vídeo inválida/)).toBeInTheDocument();
    await user.clear(within(form).getByLabelText(/URL do vídeo/));
    await user.type(within(form).getByLabelText(/URL do vídeo/), 'https://vimeo.com/76979871');
    await user.click(within(form).getByRole('button', { name: 'Salvar aula' }));
    const lista = screen.getByRole('navigation', { name: 'Aulas do curso' });
    await user.click(await within(lista).findByRole('button', { name: /Aula do Leo/ }));
    expect(screen.getByTitle('Vídeo: Aula do Leo')).toHaveAttribute(
      'src',
      'https://player.vimeo.com/video/76979871',
    );

    await user.click(screen.getByRole('button', { name: 'Editar aula' }));
    const edicao = screen.getByRole('form', { name: 'Editar aula' });
    await user.clear(within(edicao).getByLabelText(/Título/));
    await user.type(within(edicao).getByLabelText(/Título/), 'Aula editada');
    await user.click(within(edicao).getByRole('button', { name: 'Salvar aula' }));
    expect(await within(lista).findByRole('button', { name: /Aula editada/ })).toBeInTheDocument();

    await user.click(within(lista).getByRole('button', { name: /Aula editada/ }));
    await user.click(screen.getByRole('button', { name: 'Excluir aula' }));
    await waitFor(() =>
      expect(within(lista).queryByRole('button', { name: /Aula editada/ })).not.toBeInTheDocument(),
    );
    expect(confirmar).toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Voltar' })).toBeInTheDocument();
  });

  it('o mock recusa gestão para quem não é Administrador', async () => {
    const token = await entrarComoAluno();
    await expect(
      aulasApiMock.criar(token, {
        titulo: 'T',
        descricao: 'D',
        videoUrl: 'https://youtu.be/KoimlJYKiHE',
        ordem: 1,
        fonte: null,
      }),
    ).rejects.toMatchObject({ code: 'PERFIL_SEM_PERMISSAO' });
    await expect(aulasApiMock.excluir(token, 'aula-exemplo-1')).rejects.toMatchObject({ status: 403 });
  });
});

describe('player', () => {
  const base: Aula = {
    id: 'a',
    titulo: 'T',
    descricao: 'D',
    fonte: null,
    ordem: 1,
    concluida: false,
    concluidaEm: null,
    video: { tipo: 'youtube', url: '' },
  };

  it('nunca monta iframe fora dos players aceitos', () => {
    render(
      <VideoAula aula={{ ...base, video: { tipo: 'youtube', url: 'https://evil.example.com/embed/x' } }} />,
    );
    expect(screen.getByText('Vídeo indisponível.')).toBeInTheDocument();
    expect(document.querySelector('iframe')).toBeNull();
  });

  it('arquivo estático usa o elemento de vídeo nativo', () => {
    render(
      <VideoAula aula={{ ...base, video: { tipo: 'arquivo', url: 'https://cdn.exemplo.com/a.mp4' } }} />,
    );
    expect(document.querySelector('video source')).toHaveAttribute('src', 'https://cdn.exemplo.com/a.mp4');
  });

  it('videoDaUrl espelha a regra do servidor', () => {
    expect(videoDaUrl('https://youtu.be/KoimlJYKiHE')?.url).toBe(
      'https://www.youtube-nocookie.com/embed/KoimlJYKiHE',
    );
    expect(videoDaUrl('https://www.youtube.com/watch?v=KoimlJYKiHE')?.tipo).toBe('youtube');
    expect(videoDaUrl('https://player.vimeo.com/video/123')?.url).toBe('https://player.vimeo.com/video/123');
    expect(videoDaUrl('https://cdn.x.com/a.webm')?.tipo).toBe('arquivo');
    for (const u of [
      'http://youtu.be/KoimlJYKiHE',
      'javascript:alert(1)',
      'https://x.com/a.avi',
      'nada',
      'https://vimeo.com/abc',
    ])
      expect(videoDaUrl(u)).toBeNull();
  });
});

describe('cliente real da área de aulas e login do painel', () => {
  type Resposta = { status: number; data?: unknown } | 'rede';
  let rotas: Record<string, Resposta>;
  let chamadas: InternalAxiosRequestConfig[];
  const adaptador: AxiosAdapter = async (config) => {
    chamadas.push(config);
    const r = rotas[`${(config.method ?? 'get').toUpperCase()} ${config.url}`];
    if (!r) throw new Error(`rota não configurada: ${config.method} ${config.url}`);
    if (r === 'rede') throw new AxiosError('Network Error', 'ERR_NETWORK', config);
    const resposta = { data: r.data, status: r.status, statusText: '', headers: {}, config };
    if (r.status >= 400) throw new AxiosError('x', 'ERR_BAD_RESPONSE', config, null, resposta);
    return resposta;
  };
  const originalAulas = clienteAulas.defaults.adapter;
  const originalPainel = httpClient.defaults.adapter;
  beforeEach(() => {
    rotas = {};
    chamadas = [];
    clienteAulas.defaults.adapter = adaptador;
    httpClient.defaults.adapter = adaptador;
  });
  afterEach(() => {
    clienteAulas.defaults.adapter = originalAulas;
    httpClient.defaults.adapter = originalPainel;
  });

  const conta = { id: 'u1', nome: 'Ana', email: 'ana@x.com', perfil: 'Aluno' };
  const aula = {
    id: 'a1',
    titulo: 'T',
    descricao: 'D',
    video: { tipo: 'youtube', url: 'https://www.youtube-nocookie.com/embed/KoimlJYKiHE' },
    fonte: null,
    ordem: 1,
    concluida: false,
    concluidaEm: null,
  };

  it('entra, lê a conta, lista, conclui, gerencia e sai com o token no cabeçalho', async () => {
    rotas = {
      'POST /login': { status: 200, data: { dados: { token: 'tk' } } },
      'GET /me': { status: 200, data: { dados: conta } },
      'GET /aulas': { status: 200, data: { dados: [aula], resumo: { concluidas: 0 } } },
      'POST /aulas/a1/concluir': { status: 201, data: { dados: { ...aula, concluida: true } } },
      'DELETE /aulas/a1/concluir': { status: 200, data: { dados: aula } },
      'POST /aulas': { status: 201, data: { dados: aula } },
      'PATCH /aulas/a1': { status: 200, data: { dados: aula } },
      'DELETE /aulas/a1': { status: 200, data: {} },
      'POST /auth/logout': { status: 200, data: {} },
      'POST /aulas/cadastro': { status: 202, data: { mensagem: 'genérica' } },
      'POST /auth/link/verificar': {
        status: 200,
        data: { dados: { nome: 'Ana', email: 'ana@x.com', expiraEm: 'x' } },
      },
      'POST /auth/reset-password/confirm': { status: 200, data: {} },
    };
    const { token, conta: c } = await aulasApiReal.entrar(' ana@x.com ', 'S');
    expect(token).toBe('tk');
    expect(c.perfil).toBe('Aluno');
    expect(JSON.parse(chamadas[0].data)).toEqual({ email: 'ana@x.com', senha: 'S' });
    expect((await aulasApiReal.listar('tk')).aulas).toHaveLength(1);
    expect((await aulasApiReal.concluir('tk', 'a1', true)).concluida).toBe(true);
    await aulasApiReal.concluir('tk', 'a1', false);
    await aulasApiReal.criar('tk', {
      titulo: 'T',
      descricao: 'D',
      videoUrl: 'https://youtu.be/KoimlJYKiHE',
      ordem: 1,
      fonte: null,
    });
    await aulasApiReal.atualizar('tk', 'a1', { titulo: 'U' });
    await aulasApiReal.excluir('tk', 'a1');
    await aulasApiReal.sair('tk');
    expect((await aulasApiReal.cadastrar(' Ana ', ' ana@x.com ')).mensagem).toBe('genérica');
    expect((await aulasApiReal.verificarLink('l')).nome).toBe('Ana');
    await aulasApiReal.confirmar('l', 'Senha@123');
    expect(String(chamadas[2].headers?.Authorization)).toBe('Bearer tk');
  });

  it('erro do servidor vira HttpError com código; sem resposta, REDE', async () => {
    rotas = {
      'GET /aulas': { status: 403, data: { codigoErro: 'PERFIL_SEM_PERMISSAO', mensagem: 'Acesso negado' } },
      'GET /me': 'rede',
    };
    await expect(aulasApiReal.listar('tk')).rejects.toMatchObject({
      status: 403,
      code: 'PERFIL_SEM_PERMISSAO',
    });
    await expect(aulasApiReal.conta('tk')).rejects.toMatchObject({ code: 'REDE' });
    rotas = { 'GET /aulas': { status: 500 } };
    await expect(aulasApiReal.listar('tk')).rejects.toBeInstanceOf(HttpError);
  });

  it('o login do painel recusa a conta Aluno sem guardar o token', async () => {
    rotas = {
      'POST /login': {
        status: 200,
        data: { dados: { token: 'tk', idUsuario: 'u1', email: 'ana@x.com', perfil: 'Aluno' } },
      },
    };
    await expect(realApi.login({ email: 'ana@x.com', password: 'S' })).rejects.toMatchObject({
      code: 'CONTA_DA_AREA_DE_AULAS',
    });
    expect(tokenStorage.get()).toBeNull();
  });
});
