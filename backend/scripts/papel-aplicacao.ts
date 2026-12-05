// B38: papel de aplicacao no banco, separado do dono das tabelas.
//
//   npx tsx scripts/papel-aplicacao.ts        (o entrypoint roda depois do `migrate deploy`)
//
// Conecta com a DIRECT_URL (o dono, o mesmo papel das migrations) e deixa o usuario do
// DATABASE_URL (o papel com que a API conecta) com EXATAMENTE o necessario para operar:
//  - LOGIN com a senha do DATABASE_URL (cria o papel se faltar; nunca lhe da atributo de admin);
//  - CONNECT no banco e USAGE no schema public;
//  - SELECT, INSERT, UPDATE e DELETE nas tabelas de negocio; no AuditLog so SELECT e INSERT;
//  - USAGE (nextval) so nas sequences de chave das tabelas (o SERIAL do FindingStatusChange),
//    nunca na "AuditLog_sequencia_seq" da trilha, e sem SELECT/UPDATE (setval) em nenhuma;
//  - nada no _prisma_migrations, nem TRUNCATE, REFERENCES ou TRIGGER;
//  - EXECUTE so em auditoria_campo e auditoria_calcular_hash (a verificacao de integridade) e em
//    auditoria_aplicar_retencao (SECURITY DEFINER: a retencao apaga como dono, e so o que tem
//    mais de 12 meses); o encadeamento do INSERT e SECURITY DEFINER (migration papel_aplicacao);
//  - uma policy "papel_aplicacao" liberando as linhas para ele em cada tabela com RLS (o RLS
//    das tabelas existe para fechar anon/authenticated do Supabase; o dono o ignora, o papel
//    de aplicacao nao).
// Como nao e dono, o papel nao faz ALTER TABLE (nem DISABLE TRIGGER), DROP, nem GRANT.
//
// Idempotente: refaz tudo a cada execucao a partir de "nada" (revoga e concede de novo), o que
// tambem cobre tabela nova de migration nova e a restauracao do plano B, que desfaz GRANT (DT13).
// Recusa um papel com poder de administrador (superusuario, CREATEROLE, CREATEDB, REPLICATION,
// BYPASSRLS), que seja membro do dono ou que seja dono de algum objeto do schema: nesses casos a
// separacao nao vale, e o script para em vez de "consertar" um papel que nao e de aplicacao.
//
// Mesmo usuario no DATABASE_URL e na DIRECT_URL = modo de credencial unica (o de antes do B38):
// o script avisa e sai sem mexer em nada, para a subida antiga continuar funcionando.
import 'dotenv/config';
import { PrismaClient } from '@prisma/client';

export const NOME_POLICY = 'papel_aplicacao';
const SEQUENCE_DA_TRILHA = 'AuditLog_sequencia_seq';

/** Funcoes que a API chama direto (as dos triggers rodam como gatilho, sem EXECUTE). */
const FUNCOES = [
  'auditoria_campo(TEXT)',
  'auditoria_calcular_hash(TEXT, TEXT, TEXT, TEXT, TEXT, TIMESTAMP)',
  'auditoria_aplicar_retencao(INTEGER)',
];

export interface ResultadoPapel {
  modo: 'papel-separado' | 'credencial-unica';
  papel: string;
  tabelas?: number;
  policies?: number;
}

/** O papel ja entra com a URL da aplicacao (papel existe, com LOGIN e essa senha)? */
async function consegueEntrar(urlAplicacao: string): Promise<boolean> {
  const app = new PrismaClient({ datasourceUrl: urlAplicacao });
  try {
    await app.$queryRaw`SELECT 1`;
    return true;
  } catch {
    return false;
  } finally {
    await app.$disconnect();
  }
}

function usuarioDe(url: string): string {
  return decodeURIComponent(new URL(url).username);
}

/**
 * Nome do papel de aplicacao: PAPEL_APLICACAO, se vier (no pooler do Supabase o usuario da URL
 * e "<papel>.<projeto>"), ou o usuario do DATABASE_URL.
 */
export function papelDaUrl(urlAplicacao: string, explicito = process.env.PAPEL_APLICACAO): string {
  return explicito?.trim() || usuarioDe(urlAplicacao);
}

export async function garantirPapelAplicacao(urlDono: string, urlAplicacao: string, papelExplicito?: string): Promise<ResultadoPapel> {
  const papel = papelDaUrl(urlAplicacao, papelExplicito);
  const dono = usuarioDe(urlDono);
  if (papel === dono || usuarioDe(urlAplicacao) === dono) return { modo: 'credencial-unica', papel };
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(papel)) throw new Error(`nome de papel invalido: "${papel}" (use [a-z0-9_])`);
  const senha = decodeURIComponent(new URL(urlAplicacao).password);
  if (senha.length < 16) throw new Error(`a senha do papel ${papel} no DATABASE_URL precisa de pelo menos 16 caracteres`);

  const db = new PrismaClient({ datasourceUrl: urlDono });
  try {
    // Monta o comando com format(%I, %L) no proprio banco: nome e senha nunca sao concatenados.
    const sql = async (modelo: string, ...args: string[]): Promise<string> => {
      const marcadores = args.map((_, i) => `$${i + 2}::text`).join(', ');
      const [r] = await db.$queryRawUnsafe<{ s: string }[]>(`SELECT format($1::text${marcadores ? ', ' + marcadores : ''}) AS s`, modelo, ...args);
      return r.s;
    };

    const [existente] = await db.$queryRaw<
      { admin: boolean; membroDoDono: boolean; objetos: number }[]
    >`SELECT (r.rolsuper OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication OR r.rolbypassrls) AS "admin",
             pg_has_role(r.oid, current_user, 'MEMBER') AS "membroDoDono",
             (SELECT count(*)::int FROM pg_class c WHERE c.relowner = r.oid AND c.relnamespace = 'public'::regnamespace) AS "objetos"
      FROM pg_roles r WHERE r.rolname = ${papel}`;
    if (existente?.admin) throw new Error(`recusado: o papel ${papel} tem atributo de administrador; o papel de aplicacao nao pode ter`);
    if (existente?.membroDoDono) throw new Error(`recusado: o papel ${papel} e membro do dono (${dono}) e herdaria o ALTER`);
    if (existente && existente.objetos > 0) throw new Error(`recusado: o papel ${papel} e dono de ${existente.objetos} objeto(s) do schema public`);

    if (!existente) {
      try {
        await db.$executeRawUnsafe(await sql('CREATE ROLE %I LOGIN PASSWORD %L', papel, senha));
      } catch (e) {
        // Varios bancos de teste no mesmo servidor sobem juntos: outro processo pode ter criado
        // o papel (que e do servidor, nao do banco) entre a consulta e o CREATE. Segue no ALTER.
        if (!/already exists|42710|23505/.test(String(e))) throw e;
      }
    }
    // Senha so muda se o login com ela ainda nao funciona. Varios processos fazendo ALTER ROLE no
    // mesmo papel ao mesmo tempo dao "tuple concurrently updated" (o papel e do servidor): a
    // suite de testes sobe dezenas de bancos juntos; por isso a tentativa de login antes e a
    // repeticao curta depois.
    if (!(await consegueEntrar(urlAplicacao))) {
      const alterar = await sql('ALTER ROLE %I LOGIN PASSWORD %L', papel, senha);
      for (let tentativa = 1; ; tentativa++) {
        try {
          await db.$executeRawUnsafe(alterar);
          break;
        } catch (e) {
          if (tentativa >= 8 || !/concurrently updated|XX000/.test(String(e))) throw e;
          await new Promise((r) => setTimeout(r, 50 * tentativa + Math.floor(Math.random() * 100)));
        }
      }
    }

    const tabelas = await db.$queryRaw<{ nome: string; rls: boolean }[]>`
      SELECT c.relname AS "nome", c.relrowsecurity AS "rls"
      FROM pg_class c
      WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p') AND c.relname <> '_prisma_migrations'
      ORDER BY c.relname`;
    const [{ banco }] = await db.$queryRaw<{ banco: string }[]>`SELECT current_database() AS "banco"`;

    const comandos: string[] = [
      // Do zero: o que sobrou de uma versao anterior (ou de um GRANT manual) sai antes de conceder.
      await sql('REVOKE ALL ON ALL TABLES IN SCHEMA public FROM %I', papel),
      await sql('REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM %I', papel),
      await sql('REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM %I', papel),
      await sql('REVOKE CREATE ON SCHEMA public FROM %I', papel),
      await sql('GRANT CONNECT ON DATABASE %I TO %I', banco, papel),
      await sql('GRANT USAGE ON SCHEMA public TO %I', papel),
    ];
    for (const t of tabelas) {
      const privilegios = t.nome === 'AuditLog' ? 'SELECT, INSERT' : 'SELECT, INSERT, UPDATE, DELETE';
      comandos.push(await sql(`GRANT ${privilegios} ON TABLE public.%I TO %I`, t.nome, papel));
    }
    // Sequences de chave (SERIAL): o INSERT pela coluna com default nextval() pede USAGE. A da
    // trilha fica fora: quem a avanca e so o trigger, como dono (SECURITY DEFINER).
    const sequences = await db.$queryRaw<{ nome: string }[]>`
      SELECT c.relname AS "nome" FROM pg_class c
      WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'S' AND c.relname <> ${SEQUENCE_DA_TRILHA}
      ORDER BY c.relname`;
    for (const q of sequences) comandos.push(await sql('GRANT USAGE ON SEQUENCE public.%I TO %I', q.nome, papel));
    for (const f of FUNCOES) comandos.push(await sql(`GRANT EXECUTE ON FUNCTION public.${f} TO %I`, papel));

    // Policy por tabela com RLS. So recria se faltar ou se estiver para outro papel.
    const policies = await db.$queryRaw<{ tabela: string; papeis: string[] }[]>`
      SELECT tablename AS "tabela", roles::text[] AS "papeis" FROM pg_policies
      WHERE schemaname = 'public' AND policyname = ${NOME_POLICY}`;
    const atuais = new Map(policies.map((p) => [p.tabela, p.papeis]));
    let criadas = 0;
    for (const t of tabelas.filter((x) => x.rls)) {
      const papeis = atuais.get(t.nome);
      if (papeis && papeis.length === 1 && papeis[0] === papel) continue;
      if (papeis) comandos.push(await sql('DROP POLICY %I ON public.%I', NOME_POLICY, t.nome));
      comandos.push(await sql('CREATE POLICY %I ON public.%I AS PERMISSIVE FOR ALL TO %I USING (true) WITH CHECK (true)', NOME_POLICY, t.nome, papel));
      criadas++;
    }

    await db.$transaction(comandos.map((c) => db.$executeRawUnsafe(c)));
    return { modo: 'papel-separado', papel, tabelas: tabelas.length, policies: criadas };
  } finally {
    await db.$disconnect();
  }
}

// Execucao direta (entrypoint, e2e, operacao manual).
if (process.argv[1] && /papel-aplicacao\.ts$/.test(process.argv[1].replace(/\\/g, '/'))) {
  const urlDono = process.env.DIRECT_URL;
  const urlAplicacao = process.env.DATABASE_URL;
  if (!urlDono || !urlAplicacao) {
    console.error('[papel-aplicacao] defina DATABASE_URL (papel de aplicacao) e DIRECT_URL (dono)');
    process.exit(1);
  }
  try {
    const r = await garantirPapelAplicacao(urlDono, urlAplicacao);
    if (r.modo === 'credencial-unica')
      console.warn(`[papel-aplicacao] DATABASE_URL e DIRECT_URL usam o mesmo usuario (${r.papel}): credencial unica, nada a fazer. A API conecta como dono e pode desligar a trava do AuditLog (B38).`);
    else console.log(`[papel-aplicacao] ${r.papel}: permissoes de aplicacao em ${r.tabelas} tabela(s); ${r.policies} policy(ies) criada(s)`);
  } catch (e) {
    console.error('[papel-aplicacao] falhou:', e instanceof Error ? e.message : e);
    process.exit(1);
  }
}
