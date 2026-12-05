// Exigir que a requisicao tenha chegado pelo Tailscale Funnel (EXIGIR_FUNNEL, cartao B39).
//
// O tailscaled escreve `Tailscale-Funnel-Request: ?1` em toda requisicao que entra pelo Funnel
// (medido na VM em 15/10/2026). Com EXIGIR_FUNNEL=1, o middleware `exigirFunnel` recusa (403
// ORIGEM_NAO_PERMITIDA) a requisicao sem esse cabecalho.
//
// E defesa EXTRA, de procedencia do caminho, e fraca por natureza: quem alcancar a porta da API
// por outra rota pode escrever o cabecalho ele mesmo. Barra o acesso que nao sabe dele (outro
// servico da rede, um port-forward esquecido); nao substitui autenticacao, RBAC nem a porta presa
// em 127.0.0.1 (docker-compose.servidor.yml), que e a defesa de verdade.
//
// Padrao DESLIGADO, pela regra do "padrao inofensivo": desenvolvimento, suites, o compose local e
// o plano B na Vercel nao tem o cabecalho, entao ligado por omissao quebraria todos eles. So o
// docker-compose.servidor.yml liga (linha propria no `environment:`; o valor no .env sozinho nao
// chega ao container).
//
// Formato, no padrao do TRUST_PROXY: ausente, vazio ou "0" = desligado; "1" = ligado; qualquer
// outro valor ("true", "sim", " 1") faz a API RECUSAR subir, em vez de adivinhar a intencao.
//
// Excecao (lista fechada, testada): GET /health. O healthcheck do Docker o chama por dentro do
// container (wget localhost:8080/health), sem passar pelo Funnel; barra-lo deixaria a API viva e
// aparentemente morta (o compose a reiniciaria em laco). As rotas do agente osquery NAO sao
// excecao: o agente de producao fala com `baluarte.tail862474.ts.net:443`, ou seja, pelo Funnel
// (agente/instalador-windows/LEIAME.md), e a porta 8080 da VM so escuta em 127.0.0.1.

export const CABECALHO_FUNNEL = 'Tailscale-Funnel-Request';
export const VALOR_FUNNEL = '?1';

/** Valor de EXIGIR_FUNNEL fora do formato aceito: a API nao deve subir com ele. */
export class ExigirFunnelInvalido extends Error {}

/** Le EXIGIR_FUNNEL: true so com "1". Lanca ExigirFunnelInvalido para algo fora de "", "0", "1". */
export function lerExigirFunnel(valor: string | undefined = process.env.EXIGIR_FUNNEL): boolean {
  const texto = valor ?? '';
  if (texto === '' || texto === '0') return false;
  if (texto === '1') return true;
  throw new ExigirFunnelInvalido(
    `EXIGIR_FUNNEL inválido (${JSON.stringify(valor)}): use 1 para exigir o cabeçalho ` +
      `${CABECALHO_FUNNEL} do Tailscale Funnel, ou 0/vazio para não exigir.`,
  );
}
