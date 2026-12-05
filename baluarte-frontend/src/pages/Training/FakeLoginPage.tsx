import { useEffect, useState, type FormEvent } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { api } from '@/services/api';
import { isHttpError } from '@/lib/errors';
import { Button, EmptyState, FormField, Input, LoadingSpinner, describedBy } from '@/components';
import { LockIcon } from '@/components/icons';

// /t/:token/acesso — página de login FALSA da campanha de phishing simulado (#7).
//
// A linha dura do produto: a senha digitada aqui NUNCA sai do navegador. Ela vive só no estado
// local do componente e é descartada. No "entrar", o JavaScript chama
// `api.submitPhishingCredentials(token)`, que envia ao servidor APENAS o sinal de submissão (o
// token, pela URL) — nenhum valor de campo, jamais a senha. O servidor registra só o evento
// (CampaignEvent.submeteuEm + auditoria), alimenta a métrica "Submeteram credenciais" do funil e,
// logo em seguida, a pessoa cai no treinamento ("você acabou de enviar seus dados em uma página
// falsa"). Abrir a página também registra o clique do funil (via getTrainingByLink), como o
// fluxo do link do e-mail já fazia.

type Estado = 'conferindo' | 'pronto' | 'invalido';

export default function FakeLoginPage() {
  const { token = '' } = useParams<{ token: string }>();
  const navigate = useNavigate();
  const [estado, setEstado] = useState<Estado>('conferindo');
  const [email, setEmail] = useState('');
  const [senha, setSenha] = useState('');
  const [enviando, setEnviando] = useState(false);

  // No mount: valida o token e registra o clique do funil (a pessoa clicou no link do e-mail e
  // caiu aqui). O conteúdo do treinamento retornado é ignorado — esta tela é só o login falso.
  useEffect(() => {
    let cancelado = false;
    void api
      .getTrainingByLink(token)
      .then(() => {
        if (!cancelado) setEstado('pronto');
      })
      .catch((err) => {
        if (cancelado) return;
        setEstado(isHttpError(err) && err.status === 404 ? 'invalido' : 'pronto');
      });
    return () => {
      cancelado = true;
    };
  }, [token]);

  async function entrar(event: FormEvent) {
    event.preventDefault();
    setEnviando(true);
    try {
      // IMPORTANTE: só o token (pela URL) vai ao servidor. `email`/`senha` ficam aqui e são
      // descartados — a senha nunca é transmitida nem guardada.
      await api.submitPhishingCredentials(token);
      setSenha('');
      navigate(`/t/${encodeURIComponent(token)}`, { replace: true, state: { submetido: true } });
    } catch {
      // Mesmo que o registro do evento falhe, não guardamos nem reenviamos a senha: levamos a
      // pessoa ao treinamento, que é o objetivo da conscientização.
      setSenha('');
      navigate(`/t/${encodeURIComponent(token)}`, { replace: true, state: { submetido: true } });
    } finally {
      setEnviando(false);
    }
  }

  if (estado === 'conferindo') return <LoadingSpinner label="Carregando…" />;

  if (estado === 'invalido') {
    return (
      <EmptyState
        tone="error"
        title="Link inválido"
        description="O link é inválido ou a campanha foi encerrada."
        action={{ label: 'Ir para o login', to: '/login' }}
        className="min-h-[50vh]"
      />
    );
  }

  return (
    <div className="flex flex-1 items-center justify-center px-4 py-10">
      <div className="surface w-full max-w-md p-6 sm:p-8">
        <header className="flex flex-col items-center text-center">
          <span className="flex h-12 w-12 items-center justify-center rounded-xl bg-ink text-white dark:bg-white dark:text-ink">
            <LockIcon size={24} />
          </span>
          <h1 className="display mt-4 text-2xl text-ink dark:text-white">Acesse sua conta</h1>
          <p className="mt-1.5 text-sm text-slate-500 dark:text-slate-400">
            Entre com suas credenciais corporativas para continuar.
          </p>
        </header>

        <form className="mt-6 space-y-5" onSubmit={entrar} noValidate>
          <FormField label="E-mail" htmlFor="acesso-email" required>
            <Input
              id="acesso-email"
              type="email"
              autoComplete="username"
              inputMode="email"
              placeholder="voce@empresa.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              aria-describedby={describedBy('acesso-email', {})}
              required
            />
          </FormField>

          <FormField label="Senha" htmlFor="acesso-senha" required>
            <Input
              id="acesso-senha"
              type="password"
              autoComplete="current-password"
              placeholder="••••••••"
              value={senha}
              onChange={(e) => setSenha(e.target.value)}
              aria-describedby={describedBy('acesso-senha', {})}
              required
            />
          </FormField>

          <Button type="submit" className="w-full" loading={enviando}>
            Entrar
          </Button>
        </form>
      </div>
    </div>
  );
}
