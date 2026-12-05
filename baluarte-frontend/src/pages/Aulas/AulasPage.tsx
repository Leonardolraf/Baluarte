import { useCallback, useEffect, useMemo, useState } from 'react';
import { useForm } from 'react-hook-form';
import { Navigate, useNavigate } from 'react-router-dom';
import {
  Button,
  ErrorState,
  FormErrorBanner,
  FormField,
  Input,
  LoadingSpinner,
  Textarea,
  describedBy,
} from '@/components';
import { errorMessage, isHttpError } from '@/lib/errors';
import {
  aulasApi,
  ehAdministrador,
  sessaoAulas,
  type Aula,
  type AulaInput,
  type ContaAulas,
} from '@/services/aulas';

// Área de aulas (#12): o curso em ordem, o player da aula escolhida, o progresso de quem está
// logado e, para o Administrador, o cadastro, a edição e a exclusão das aulas. O perfil vem do
// servidor (GET /me); a tela só esconde os botões de gestão, quem recusa é a API.

/** Prefixos aceitos no iframe: a API já devolve a URL canônica, e a tela confere de novo. */
const EMBEDS = ['https://www.youtube-nocookie.com/embed/', 'https://player.vimeo.com/video/'];

export function VideoAula({ aula }: { aula: Aula }) {
  const { tipo, url } = aula.video;
  if (tipo === 'arquivo') {
    // A aula guarda só a URL do vídeo, sem arquivo de legenda (não há upload pela API). Legenda
    // fica com quem grava o conteúdo; YouTube e Vimeo trazem a do próprio player.
    return (
      // eslint-disable-next-line jsx-a11y/media-has-caption
      <video
        key={url}
        controls
        preload="metadata"
        className="aspect-video w-full rounded-lg bg-black"
        aria-label={`Vídeo: ${aula.titulo}`}
      >
        <source src={url} />
        Seu navegador não reproduz este vídeo. <a href={url}>Abrir o arquivo</a>.
      </video>
    );
  }
  if (!EMBEDS.some((p) => url.startsWith(p))) {
    return <p className="text-sm text-slate-500">Vídeo indisponível.</p>;
  }
  return (
    <div className="aspect-video w-full overflow-hidden rounded-lg bg-black">
      <iframe
        key={url}
        src={url}
        title={`Vídeo: ${aula.titulo}`}
        className="h-full w-full"
        loading="lazy"
        referrerPolicy="strict-origin-when-cross-origin"
        sandbox="allow-scripts allow-same-origin allow-presentation"
        allow="encrypted-media; picture-in-picture; fullscreen"
        allowFullScreen
      />
    </div>
  );
}

type Sessao = { token: string; conta: ContaAulas };

function useSessaoAulas() {
  const [sessao, setSessao] = useState<Sessao | null>(null);
  const [estado, setEstado] = useState<'carregando' | 'ok' | 'anonimo'>('carregando');
  useEffect(() => {
    const token = sessaoAulas.token();
    if (!token) {
      setEstado('anonimo');
      return;
    }
    let ativo = true;
    aulasApi
      .conta(token)
      .then((conta) => ativo && (setSessao({ token, conta }), setEstado('ok')))
      .catch(() => {
        if (!ativo) return;
        if (sessaoAulas.propria()) sessaoAulas.limpar();
        setEstado('anonimo');
      });
    return () => {
      ativo = false;
    };
  }, []);
  return { sessao, estado };
}

export default function AulasPage() {
  const { sessao, estado } = useSessaoAulas();
  if (estado === 'carregando') return <LoadingSpinner label="Carregando…" />;
  if (estado === 'anonimo' || !sessao) return <Navigate to="/aulas/entrar" replace />;
  return <Curso sessao={sessao} />;
}

function Curso({ sessao }: { sessao: Sessao }) {
  const navigate = useNavigate();
  const [aulas, setAulas] = useState<Aula[] | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [atualId, setAtualId] = useState<string | null>(null);
  const [editando, setEditando] = useState<Aula | 'nova' | null>(null);
  const [salvando, setSalvando] = useState(false);
  const admin = ehAdministrador(sessao.conta);

  const carregar = useCallback(async () => {
    setErro(null);
    try {
      const { aulas: lista } = await aulasApi.listar(sessao.token);
      setAulas(lista);
      setAtualId((id) =>
        id && lista.some((a) => a.id === id)
          ? id
          : ((lista.find((a) => !a.concluida) ?? lista[0])?.id ?? null),
      );
    } catch (e) {
      setErro(errorMessage(e, 'Não foi possível carregar as aulas.'));
    }
  }, [sessao.token]);

  useEffect(() => {
    void carregar();
  }, [carregar]);

  const atual = useMemo(() => aulas?.find((a) => a.id === atualId) ?? null, [aulas, atualId]);
  const concluidas = aulas?.filter((a) => a.concluida).length ?? 0;

  const sair = async () => {
    if (sessaoAulas.propria()) {
      await aulasApi.sair(sessao.token).catch(() => undefined);
      sessaoAulas.limpar();
    }
    navigate('/aulas/entrar', { replace: true });
  };

  const alternar = async (aula: Aula) => {
    setSalvando(true);
    try {
      const nova = await aulasApi.concluir(sessao.token, aula.id, !aula.concluida);
      setAulas((l) => l?.map((a) => (a.id === nova.id ? nova : a)) ?? l);
    } catch (e) {
      setErro(errorMessage(e, 'Não foi possível salvar o progresso.'));
    } finally {
      setSalvando(false);
    }
  };

  const excluir = async (aula: Aula) => {
    if (!window.confirm(`Excluir a aula "${aula.titulo}"? O progresso dos alunos nela também sai.`)) return;
    try {
      await aulasApi.excluir(sessao.token, aula.id);
      await carregar();
    } catch (e) {
      setErro(errorMessage(e, 'Não foi possível excluir a aula.'));
    }
  };

  if (!aulas && !erro) return <LoadingSpinner label="Carregando aulas…" />;
  if (!aulas) return <ErrorState message={erro ?? undefined} onRetry={() => void carregar()} />;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="label-caps">Olá, {sessao.conta.nome}</p>
          <h1 className="display text-3xl text-ink dark:text-white">Aulas de segurança</h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400" aria-live="polite">
            {concluidas} de {aulas.length} {aulas.length === 1 ? 'aula concluída' : 'aulas concluídas'}
          </p>
        </div>
        <div className="flex gap-2">
          {admin && (
            <Button variant="outline" onClick={() => setEditando('nova')}>
              Nova aula
            </Button>
          )}
          <Button variant="ghost" onClick={() => void sair()}>
            {sessaoAulas.propria() ? 'Sair' : 'Voltar'}
          </Button>
        </div>
      </div>

      <FormErrorBanner id="aulas-tela-erro" message={erro} />

      {editando && (
        <FormularioAula
          aula={editando === 'nova' ? null : editando}
          proximaOrdem={Math.max(0, ...aulas.map((a) => a.ordem)) + 1}
          token={sessao.token}
          onFechar={() => setEditando(null)}
          onSalvo={async () => {
            setEditando(null);
            await carregar();
          }}
        />
      )}

      {aulas.length === 0 ? (
        <p className="surface p-6 text-sm text-slate-500">Nenhuma aula publicada ainda.</p>
      ) : (
        <div className="grid gap-6 lg:grid-cols-[1fr_18rem]">
          {atual && (
            <article className="surface flex flex-col gap-4 p-4 sm:p-6" aria-labelledby="aula-atual-titulo">
              <VideoAula aula={atual} />
              <div className="flex flex-wrap items-start justify-between gap-3">
                <h2 id="aula-atual-titulo" className="display text-2xl text-ink dark:text-white">
                  {atual.ordem}. {atual.titulo}
                </h2>
                <Button
                  variant={atual.concluida ? 'outline' : 'primary'}
                  onClick={() => void alternar(atual)}
                  loading={salvando}
                >
                  {atual.concluida ? 'Desmarcar conclusão' : 'Marcar como concluída'}
                </Button>
              </div>
              <p className="whitespace-pre-line text-sm leading-relaxed text-slate-700 dark:text-slate-300">
                {atual.descricao}
              </p>
              {atual.fonte && (
                <p className="text-xs text-slate-500 dark:text-slate-400">Fonte: {atual.fonte}</p>
              )}
              {admin && (
                <div className="flex gap-2 border-t border-slate-200 pt-4 dark:border-slate-800">
                  <Button variant="outline" size="sm" onClick={() => setEditando(atual)}>
                    Editar aula
                  </Button>
                  <Button variant="danger" size="sm" onClick={() => void excluir(atual)}>
                    Excluir aula
                  </Button>
                </div>
              )}
            </article>
          )}
          <nav aria-label="Aulas do curso">
            <ol className="flex flex-col gap-1">
              {aulas.map((a) => (
                <li key={a.id}>
                  <button
                    type="button"
                    onClick={() => setAtualId(a.id)}
                    aria-current={a.id === atualId ? 'true' : undefined}
                    className={`flex w-full items-start gap-2 rounded-lg px-3 py-2 text-left text-sm ${
                      a.id === atualId
                        ? 'bg-ink text-white dark:bg-white dark:text-ink'
                        : 'hover:bg-slate-100 dark:hover:bg-slate-800'
                    }`}
                  >
                    <span aria-hidden="true">{a.concluida ? '✓' : `${a.ordem}.`}</span>
                    <span className="flex-1">{a.titulo}</span>
                    {a.concluida && <span className="sr-only">(concluída)</span>}
                  </button>
                </li>
              ))}
            </ol>
          </nav>
        </div>
      )}
    </div>
  );
}

type ValoresAula = { titulo: string; descricao: string; videoUrl: string; ordem: string; fonte: string };

function FormularioAula({
  aula,
  proximaOrdem,
  token,
  onFechar,
  onSalvo,
}: {
  aula: Aula | null;
  proximaOrdem: number;
  token: string;
  onFechar: () => void;
  onSalvo: () => Promise<void>;
}) {
  const [erro, setErro] = useState<string | null>(null);
  const { register, handleSubmit, formState } = useForm<ValoresAula>({
    defaultValues: {
      titulo: aula?.titulo ?? '',
      descricao: aula?.descricao ?? '',
      videoUrl: aula?.video.url ?? '',
      ordem: String(aula?.ordem ?? proximaOrdem),
      fonte: aula?.fonte ?? '',
    },
  });
  const { errors, isSubmitting } = formState;

  const salvar = async (v: ValoresAula) => {
    setErro(null);
    const input: AulaInput = {
      titulo: v.titulo.trim(),
      descricao: v.descricao.trim(),
      videoUrl: v.videoUrl.trim(),
      ordem: Number(v.ordem),
      fonte: v.fonte.trim() || null,
    };
    try {
      if (aula) await aulasApi.atualizar(token, aula.id, input);
      else await aulasApi.criar(token, input);
      await onSalvo();
    } catch (e) {
      setErro(isHttpError(e) || e instanceof Error ? errorMessage(e) : 'Não foi possível salvar a aula.');
    }
  };

  const campo = (id: keyof ValoresAula) => ({
    id: `aula-${id}`,
    invalid: !!errors[id],
    'aria-describedby': describedBy(`aula-${id}`, { error: errors[id]?.message }),
  });

  return (
    <form
      className="surface grid gap-4 p-4 sm:grid-cols-2 sm:p-6"
      onSubmit={handleSubmit(salvar)}
      noValidate
      aria-label={aula ? 'Editar aula' : 'Nova aula'}
    >
      <h2 className="display text-xl text-ink dark:text-white sm:col-span-2">
        {aula ? 'Editar aula' : 'Nova aula'}
      </h2>
      <FormField
        label="Título"
        htmlFor="aula-titulo"
        error={errors.titulo?.message}
        required
        className="sm:col-span-2"
      >
        <Input
          {...campo('titulo')}
          maxLength={120}
          {...register('titulo', { validate: (v) => (v.trim() ? true : 'Título é obrigatório') })}
        />
      </FormField>
      <FormField
        label="Descrição"
        htmlFor="aula-descricao"
        error={errors.descricao?.message}
        required
        className="sm:col-span-2"
      >
        <Textarea
          {...campo('descricao')}
          rows={5}
          maxLength={2000}
          {...register('descricao', { validate: (v) => (v.trim() ? true : 'Descrição é obrigatória') })}
        />
      </FormField>
      <FormField
        label="URL do vídeo"
        htmlFor="aula-videoUrl"
        error={errors.videoUrl?.message}
        hint="Link https do YouTube, do Vimeo ou de um arquivo .mp4/.webm. Não há envio de vídeo pelo Baluarte."
        required
        className="sm:col-span-2"
      >
        <Input
          {...campo('videoUrl')}
          type="url"
          maxLength={500}
          {...register('videoUrl', { validate: (v) => (v.trim() ? true : 'URL do vídeo é obrigatória') })}
        />
      </FormField>
      <FormField label="Ordem" htmlFor="aula-ordem" error={errors.ordem?.message} required>
        <Input
          {...campo('ordem')}
          type="number"
          min={1}
          max={10000}
          {...register('ordem', {
            validate: (v) =>
              /^\d+$/.test(v) && Number(v) >= 1 && Number(v) <= 10000
                ? true
                : 'Ordem deve ser um inteiro de 1 a 10000',
          })}
        />
      </FormField>
      <FormField
        label="Fonte (opcional)"
        htmlFor="aula-fonte"
        hint="Cite a origem quando o vídeo for de terceiros."
      >
        <Input {...campo('fonte')} maxLength={300} {...register('fonte')} />
      </FormField>
      <FormErrorBanner id="aula-form-erro" message={erro} className="sm:col-span-2" />
      <div className="flex gap-2 sm:col-span-2">
        <Button type="submit" loading={isSubmitting}>
          Salvar aula
        </Button>
        <Button type="button" variant="ghost" onClick={onFechar}>
          Cancelar
        </Button>
      </div>
    </form>
  );
}
