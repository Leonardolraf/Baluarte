import { useEffect, useState, type ReactNode } from 'react';
import { useForm } from 'react-hook-form';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  Button,
  FormErrorBanner,
  FormField,
  Input,
  LinkButton,
  LoadingSpinner,
  describedBy,
} from '@/components';
import { errorMessage } from '@/lib/errors';
import { aulasApi, sessaoAulas, type LinkConfirmacao } from '@/services/aulas';

// Telas públicas da área de aulas (#12): entrar, cadastro aberto e confirmação do e-mail (que
// cria a senha pelo link de uso único). Nenhuma delas tem campo de perfil: quem se cadastra é
// sempre Aluno, decidido pelo servidor.

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const SENHA_MIN = 8;
const SENHA_MAX = 64;

function Cartao({
  titulo,
  descricao,
  children,
}: {
  titulo: string;
  descricao?: string;
  children: ReactNode;
}) {
  return (
    <div className="mx-auto w-full max-w-md">
      <div className="surface p-6 sm:p-8">
        <h1 className="display text-2xl text-ink dark:text-white">{titulo}</h1>
        {descricao && <p className="mt-1.5 text-sm text-slate-500 dark:text-slate-400">{descricao}</p>}
        <div className="mt-6">{children}</div>
      </div>
    </div>
  );
}

function linkTexto(to: string, texto: string) {
  return (
    <Link to={to} className="font-medium text-ink underline-offset-4 hover:underline dark:text-white">
      {texto}
    </Link>
  );
}

// ---- Entrar -------------------------------------------------------------------

export function AulasEntrarPage() {
  const navigate = useNavigate();
  const [erro, setErro] = useState<string | null>(null);
  const { register, handleSubmit, formState } = useForm<{ email: string; senha: string }>({
    defaultValues: { email: '', senha: '' },
  });
  const { errors, isSubmitting } = formState;

  const entrar = async (v: { email: string; senha: string }) => {
    setErro(null);
    try {
      const { token } = await aulasApi.entrar(v.email, v.senha);
      sessaoAulas.guardar(token);
      navigate('/aulas', { replace: true });
    } catch (e) {
      setErro(errorMessage(e, 'Não foi possível entrar. Tente novamente.'));
    }
  };

  return (
    <Cartao
      titulo="Entrar nas aulas"
      descricao="Use o e-mail e a senha que você criou ao confirmar o cadastro."
    >
      <form className="space-y-5" onSubmit={handleSubmit(entrar)} noValidate>
        <FormField label="E-mail" htmlFor="aulas-email" error={errors.email?.message} required>
          <Input
            id="aulas-email"
            type="email"
            autoComplete="email"
            invalid={!!errors.email}
            aria-describedby={describedBy('aulas-email', { error: errors.email?.message })}
            {...register('email', {
              required: 'E-mail é obrigatório',
              pattern: { value: EMAIL, message: 'Formato de e-mail inválido' },
            })}
          />
        </FormField>
        <FormField label="Senha" htmlFor="aulas-senha" error={errors.senha?.message} required>
          <Input
            id="aulas-senha"
            type="password"
            autoComplete="current-password"
            invalid={!!errors.senha}
            aria-describedby={describedBy('aulas-senha', { error: errors.senha?.message })}
            {...register('senha', { required: 'Senha é obrigatória' })}
          />
        </FormField>
        <FormErrorBanner id="aulas-erro" message={erro} />
        <Button type="submit" className="w-full" loading={isSubmitting}>
          Entrar
        </Button>
        <p className="text-center text-sm text-slate-500 dark:text-slate-400">
          Ainda não tem conta? {linkTexto('/aulas/cadastro', 'Cadastre-se')} ·{' '}
          {linkTexto('/reset-password', 'Esqueci minha senha')}
        </p>
      </form>
    </Cartao>
  );
}

// ---- Cadastro aberto ------------------------------------------------------------

export function AulasCadastroPage() {
  const [resultado, setResultado] = useState<{ mensagem: string; demoToken?: string } | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const { register, handleSubmit, formState } = useForm<{ nome: string; email: string }>({
    defaultValues: { nome: '', email: '' },
  });
  const { errors, isSubmitting } = formState;

  const cadastrar = async (v: { nome: string; email: string }) => {
    setErro(null);
    try {
      setResultado(await aulasApi.cadastrar(v.nome, v.email));
    } catch (e) {
      setErro(errorMessage(e, 'Não foi possível concluir o cadastro. Tente novamente.'));
    }
  };

  if (resultado) {
    return (
      <Cartao titulo="Confira seu e-mail">
        <p role="status" className="text-sm text-slate-600 dark:text-slate-300">
          {resultado.mensagem}
        </p>
        <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">
          O link vale por 24 horas e só pode ser usado uma vez. Não chegou? Veja a caixa de spam.
        </p>
        {resultado.demoToken && (
          <div
            role="note"
            className="mt-5 rounded-lg border border-slate-200 bg-slate-50 p-4 dark:border-slate-800 dark:bg-slate-800/50"
          >
            <p className="label-caps">Ambiente de demonstração</p>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              Nenhum e-mail é enviado aqui. Este é o link que chegaria na caixa de entrada.
            </p>
            <LinkButton
              to={`/aulas/confirmar?token=${encodeURIComponent(resultado.demoToken)}`}
              variant="outline"
              className="mt-3 w-full"
            >
              Confirmar e criar senha
            </LinkButton>
          </div>
        )}
        <LinkButton to="/aulas/entrar" variant="ghost" className="mt-4 w-full">
          Ir para a entrada
        </LinkButton>
      </Cartao>
    );
  }

  return (
    <Cartao
      titulo="Cadastro nas aulas"
      descricao="Aulas gratuitas de conscientização em segurança. Enviaremos um link para você confirmar o e-mail e criar sua senha."
    >
      <form className="space-y-5" onSubmit={handleSubmit(cadastrar)} noValidate>
        <FormField label="Nome" htmlFor="aulas-nome" error={errors.nome?.message} required>
          <Input
            id="aulas-nome"
            autoComplete="name"
            maxLength={100}
            invalid={!!errors.nome}
            aria-describedby={describedBy('aulas-nome', { error: errors.nome?.message })}
            {...register('nome', {
              validate: (v) => (v.trim() ? true : 'Nome é obrigatório'),
              maxLength: { value: 100, message: 'Nome deve ter até 100 caracteres' },
            })}
          />
        </FormField>
        <FormField label="E-mail" htmlFor="aulas-cad-email" error={errors.email?.message} required>
          <Input
            id="aulas-cad-email"
            type="email"
            autoComplete="email"
            invalid={!!errors.email}
            aria-describedby={describedBy('aulas-cad-email', { error: errors.email?.message })}
            {...register('email', {
              required: 'E-mail é obrigatório',
              pattern: { value: EMAIL, message: 'Formato de e-mail inválido' },
            })}
          />
        </FormField>
        <FormErrorBanner id="aulas-cad-erro" message={erro} />
        <Button type="submit" className="w-full" loading={isSubmitting}>
          Cadastrar
        </Button>
        <p className="text-center text-sm text-slate-500 dark:text-slate-400">
          Já tem conta? {linkTexto('/aulas/entrar', 'Entrar')}
        </p>
      </form>
    </Cartao>
  );
}

// ---- Confirmação do e-mail (cria a senha) -----------------------------------------

function problemaDaSenha(s: string): string | true {
  if (s.length < SENHA_MIN) return `A senha deve ter no mínimo ${SENHA_MIN} caracteres`;
  if (s.length > SENHA_MAX) return `A senha deve ter no máximo ${SENHA_MAX} caracteres`;
  if (!(/[a-z]/.test(s) && /[A-Z]/.test(s))) return 'A senha deve conter letras maiúsculas e minúsculas';
  if (!(/\d/.test(s) && /[^A-Za-z0-9]/.test(s)))
    return 'A senha deve conter pelo menos um número e um símbolo';
  return true;
}

export function AulasConfirmarPage() {
  const [params] = useSearchParams();
  const token = params.get('token')?.trim() ?? '';
  const [link, setLink] = useState<LinkConfirmacao | null>(null);
  const [estado, setEstado] = useState<'conferindo' | 'valido' | 'invalido' | 'pronto'>(
    token ? 'conferindo' : 'invalido',
  );
  const [erro, setErro] = useState<string | null>(null);
  const { register, handleSubmit, getValues, formState } = useForm<{ senha: string; confirmacao: string }>({
    defaultValues: { senha: '', confirmacao: '' },
  });
  const { errors, isSubmitting } = formState;

  useEffect(() => {
    if (!token) return;
    let ativo = true;
    aulasApi
      .verificarLink(token)
      .then((l) => ativo && (setLink(l), setEstado('valido')))
      .catch(() => ativo && setEstado('invalido'));
    return () => {
      ativo = false;
    };
  }, [token]);

  const confirmar = async (v: { senha: string }) => {
    setErro(null);
    try {
      await aulasApi.confirmar(token, v.senha);
      setEstado('pronto');
    } catch (e) {
      setErro(errorMessage(e, 'Não foi possível criar a senha. Tente novamente.'));
    }
  };

  if (estado === 'conferindo') return <LoadingSpinner label="Conferindo o link…" />;
  if (estado === 'invalido')
    return (
      <Cartao
        titulo="Link inválido ou expirado"
        descricao="O link vale por 24 horas e só pode ser usado uma vez."
      >
        <LinkButton to="/aulas/cadastro" className="w-full">
          Pedir um link novo
        </LinkButton>
      </Cartao>
    );
  if (estado === 'pronto')
    return (
      <Cartao titulo="E-mail confirmado" descricao="Sua senha foi criada. Agora é só entrar.">
        <LinkButton to="/aulas/entrar" className="w-full">
          Entrar nas aulas
        </LinkButton>
      </Cartao>
    );

  return (
    <Cartao
      titulo="Crie sua senha"
      descricao={link ? `Olá, ${link.nome}. Confirme o e-mail ${link.email} criando a sua senha.` : undefined}
    >
      <form className="space-y-5" onSubmit={handleSubmit(confirmar)} noValidate>
        <FormField
          label="Senha"
          htmlFor="aulas-nova-senha"
          error={errors.senha?.message}
          hint="8 a 64 caracteres, com maiúscula, minúscula, número e símbolo."
          required
        >
          <Input
            id="aulas-nova-senha"
            type="password"
            autoComplete="new-password"
            invalid={!!errors.senha}
            aria-describedby={describedBy('aulas-nova-senha', { error: errors.senha?.message, hint: true })}
            {...register('senha', { validate: problemaDaSenha })}
          />
        </FormField>
        <FormField
          label="Repita a senha"
          htmlFor="aulas-confirmacao"
          error={errors.confirmacao?.message}
          required
        >
          <Input
            id="aulas-confirmacao"
            type="password"
            autoComplete="new-password"
            invalid={!!errors.confirmacao}
            aria-describedby={describedBy('aulas-confirmacao', { error: errors.confirmacao?.message })}
            {...register('confirmacao', {
              validate: (v) => (v === getValues('senha') ? true : 'As senhas não conferem'),
            })}
          />
        </FormField>
        <FormErrorBanner id="aulas-conf-erro" message={erro} />
        <Button type="submit" className="w-full" loading={isSubmitting}>
          Confirmar e criar senha
        </Button>
      </form>
    </Cartao>
  );
}
