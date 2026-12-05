# Política de alvos internos das campanhas de phishing simulado

Este documento descreve a política de destinatários das campanhas de phishing
simulado, a allowlist `DOMINIO_INTERNO`, a trava de produção
`CAMPANHA_SEM_TRAVA_DOMINIO` e o procedimento para registrar um alvo de teste
legítimo. A regra vale para a plataforma inteira; as decisões de implementação
estão em `backend/src/models/dominio.model.ts`.

## Política

A plataforma dispara campanha de phishing simulado **apenas para alvos
internos**. Um destinatário é interno quando atende às duas condições:

1. É um usuário **cadastrado e com status `Ativo`** (todo evento de campanha
   exige `CampaignEvent.userId`; destinatário não cadastrado é recusado).
2. Seu e-mail pertence à allowlist `DOMINIO_INTERNO` — termina num domínio
   liberado ou consta como endereço avulso liberado.

A validação do destinatário é do **servidor**. A API recusa um e-mail externo
com `422 DESTINATARIO_EXTERNO` (`backend/src/controllers/campanha.controller.ts`).
O frontend apenas exibe os domínios internos (via `VITE_DOMINIO_INTERNO`) e não
bloqueia nada por conta própria.

## Formato de `DOMINIO_INTERNO`

A variável de ambiente `DOMINIO_INTERNO` aceita uma lista, separada por vírgula,
ponto e vírgula ou espaço, de duas espécies de entrada:

- **Domínios**, com ou sem `@` (`@baluarte.test` ou `baluarte.test`): liberam
  qualquer endereço daquele domínio.
- **Endereços avulsos** (`pessoa@exemplo.com`): liberam um único endereço, sem
  liberar o provedor inteiro.

Exemplo: `DOMINIO_INTERNO=@baluarte.test,conta-de-teste@exemplo.com` libera todo
o domínio `@baluarte.test` e o endereço único `conta-de-teste@exemplo.com`.

Sem entrada válida, vale apenas o domínio padrão `@empresa.com` (o domínio do
contrato de teste N2 AT1, usado por Newman, Robot e pelo seed de contrato).

Em **produção** (`NODE_ENV=production`), `DOMINIO_INTERNO` é obrigatório e
precisa ser o domínio próprio da empresa: a API recusa subir quando a variável
está ausente, inválida ou usa `@empresa.com` — domínio de um terceiro real
(`validarDominioInterno()`).

> **Atenção à exposição de dado pessoal (LGPD):** um endereço avulso é dado
> pessoal. Ele fica **só** em `DOMINIO_INTERNO`, no ambiente do servidor. Nunca
> deve ir para uma variável com prefixo `VITE_` (que vira JavaScript público) —
> em `VITE_DOMINIO_INTERNO` entram apenas domínios, nunca endereços de pessoas.

## Trava de produção: `CAMPANHA_SEM_TRAVA_DOMINIO`

`CAMPANHA_SEM_TRAVA_DOMINIO` é um flag aditivo, **desligado por padrão** (ausente
ou diferente de `1`). Com `CAMPANHA_SEM_TRAVA_DOMINIO=1`, a trava de domínio cai
e qualquer usuário cadastrado e `Ativo` passa a ser destinatário válido, de
qualquer domínio (gmail, outlook e outros). A segunda condição da política — o
gate de "cadastrado e Ativo" — continua valendo; endereço não cadastrado segue
recusado.

**Em produção, `CAMPANHA_SEM_TRAVA_DOMINIO` fica desligado (`0` ou ausente), e
isso é garantido pelo código.** Com `NODE_ENV=production` e o flag ligado, a API
**recusa subir** — falha rápido no boot, com mensagem que cita o nome da variável
(`validarTravaDominio()`, chamada em `src/server.ts` e `backend/api/index.ts`,
junto de `validarDominioInterno()` e `validarChavesJwt()`). O flag destina-se
apenas a ambiente de teste local. **Fora de produção segue sendo só convenção:**
o flag continua permitido para teste e não derruba a subida.

Por que a guarda não quebra a produção atual: o padrão do flag é desligado, e a
VM roda com ele em `0` — então a guarda não dispara no boot de hoje.

Ligar o flag em produção (antes desta guarda, ou tentando subir com ele agora)
tem três consequências:

- **Vetor de abuso:** a campanha deixa de estar limitada a alvos internos, o que
  contraria o propósito da ferramenta.
- **Contraria a afirmação "só internos":** a plataforma não pode mais afirmar
  que bloqueia disparo para endereços externos.
- **Quebra o contrato N2 AT1:** o caso CT-C2 do Newman envia um endereço externo
  e exige `422 DESTINATARIO_EXTERNO`; com o flag ligado a resposta deixa de ser
  422 e a asserção falha.

## Registrar um alvo de teste legítimo

Para exercitar o recebimento de uma campanha numa caixa real (por exemplo, para
testar o fluxo recebe → clica → treinamento) sem liberar o domínio inteiro de um
provedor, o procedimento preserva a trava e usa a allowlist:

1. Manter `CAMPANHA_SEM_TRAVA_DOMINIO` **desligado** (a trava continua valendo).
2. Acrescentar o endereço a `DOMINIO_INTERNO`, um a um
   (ex.: `DOMINIO_INTERNO=@baluarte.test,conta-de-teste@exemplo.com`). O valor
   fica só no `.env` do servidor, nunca em arquivo versionado nem em variável
   `VITE_`.
3. Recriar o contêiner do backend para o novo valor entrar em vigor.
4. Registrar no quadro do projeto que o endereço é um alvo de teste e mantê-lo
   documentado enquanto permanecer na allowlist; removê-lo quando não for mais
   necessário.

O endereço precisa ainda corresponder a um usuário cadastrado e `Ativo` — a
allowlist libera o domínio/endereço, mas não dispensa o cadastro.
