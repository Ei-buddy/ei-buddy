# api

Fastify — REST, webhooks e runtime do agente.

**Estado:** 🟡 base pronta (contexto, erro padronizado, validação,
observabilidade); sem rotas de negócio · `NR-014`, `NR-026`, `NR-027`

## Responsabilidade

Ser a porta de entrada única: autenticar, montar o contexto de execução, validar
a entrada e **chamar o caso de uso**.

**O que não faz:** decidir regra de negócio. Um handler faz exatamente três
coisas.

```ts
app.post('/v1/sales', async (req, reply) => {
  const input = CreateSaleInput.parse(req.body) // contracts
  const ctx = buildContext(req) // quem, qual empresa, qual canal
  const sale = await registerSale(deps, ctx, input) // core decide tudo
  return reply.code(201).send(sale)
})
```

Se um handler tem `if` de regra de negócio, a regra está no lugar errado — e o
canal WhatsApp deixou de aplicá-la.

## Fronteiras

|                       |                                                           |
| --------------------- | --------------------------------------------------------- |
| **Depende de**        | `core`, `contracts`, `money`, `observability`             |
| **Composição apenas** | `db` e os adapters, **só** em `src/composition.ts`        |
| **Proibido**          | importar `domain`; importar `db` fora de `composition.ts` |

A regra `handler-nao-importa-db` da CI barra a violação. Foi verificada com um
arquivo que a viola de propósito.

## Estrutura

```
src/
├── index.ts          servidor, sinais de encerramento
├── composition.ts    RAIZ DE COMPOSICAO — o unico lugar que vê db e adapters
├── routes/           handlers por recurso
├── webhooks/         entrada de provedores externos
├── plugins/          autenticação, contexto, tratamento de erro
└── agent/            entrada do runtime do assistente
```

## Health check

```bash
curl -s localhost:3333/health | jq
```

```json
{
  "status": "ok",
  "uptimeSeconds": 8,
  "checks": {
    "database": { "ok": true, "latencyMs": 24, "version": "PostgreSQL 17.11" },
    "redis": { "ok": true, "latencyMs": 11 }
  }
}
```

| Rota           | O quê                                                            |
| -------------- | ---------------------------------------------------------------- |
| `/health`      | dependências de verdade; responde **503** se qualquer uma falhar |
| `/health/live` | só o processo; não toca em dependência externa                   |

`/health` responder 200 sempre não serve para nada.

## Formato de erro

Um envelope só, para todo erro — cliente que trata um trata todos:

```json
{
  "error": {
    "code": "VALIDATION_FAILED",
    "message": "Confira os campos indicados e tente de novo.",
    "fields": [{ "path": "items.0.quantity", "message": "Quantidade minima e 1." }]
  },
  "requestId": "73736f74-6791-46d8-b354-56c3890272b7"
}
```

| `code`              | Status | Quando                                                      |
| ------------------- | -----: | ----------------------------------------------------------- |
| `VALIDATION_FAILED` |    400 | entrada não passou no schema de `contracts`                 |
| `UNAUTHORIZED`      |    401 | sem credencial ou credencial inválida                       |
| `FORBIDDEN`         |    403 | papel não permite — **nunca** para recurso de outra empresa |
| `NOT_FOUND`         |    404 | não existe, ou é de outra empresa                           |
| `CONFLICT`          |    409 | conflita com o estado atual                                 |
| `RATE_LIMITED`      |    429 | limite estourado                                            |
| `INTERNAL`          |    500 | inesperado — mensagem genérica                              |

`fields` só vem preenchido em `VALIDATION_FAILED`; nos demais é `[]`.

**Erro inesperado nunca vaza detalhe.** O 500 responde texto genérico e o erro
real vai para o log. `requestId` correlaciona os dois — é o que o suporte pede
em vez de "deu erro".

## Contexto de execução

`buildExecutionContext` monta `(empresa, usuário, papel, canal, requestId,
idempotencyKey, now)` a partir do principal autenticado. É função pura, então
testa sem servidor.

**`companyId` vem do principal, nunca do corpo** — [princípio 8](../../docs/arquitetura/principios.md).
Quem resolve o principal é a autenticação (`NR-014`); até ela existir,
`requireContext` responde 401, que é melhor que inventar um contexto.

A DEC-008 fechou pela
[ADR-0002](../../docs/decisoes/adr/0002-autenticacao-identidade-propria.md): o
papel e a sessão são **nossos**, e o provedor externo só prova identidade, por
trás da porta `IdentityProvider`. Consequência para este app: o principal sai
de `company_users`, e não de um _claim_ de token de terceiro — trocar de
provedor não toca em rota nenhuma.

## Nota da venda

| Rota                                 | O quê                                                                                    |
| ------------------------------------ | ---------------------------------------------------------------------------------------- |
| `POST /vendas/:id/nota`              | pede a NFC-e: `202`. Repetir enquanto ela anda também responde `202`, e é o mesmo pedido |
| `GET /vendas/:id/nota`               | o estado: `status` e `environment`, mais os campos de cada estado                        |
| `POST /vendas/:id/nota/cancelamento` | cancela a autorizada, até 30 minutos depois da emissão                                   |

| `status`                    | O que quer dizer                                  | Campos                                                         |
| --------------------------- | ------------------------------------------------- | -------------------------------------------------------------- |
| `pending`                   | nunca foi pedida                                  | nenhum                                                         |
| `processing`                | pedida e sem resposta (TRI-024)                   | `requestedAt`; `isWithdrawn`, quando o estorno parou os envios |
| `authorized`, `contingency` | tem nota                                          | `accessKey`, `number`, `series`, `xml`, `issuedAt`             |
| `rejected`                  | não saiu; dá para corrigir e pedir de novo        | `rejection.code`, `rejection.message`                          |
| `cancelled`                 | saiu e foi cancelada; a venda não tem uma segunda | nenhum                                                         |

`POST /sales/:id/cancelar` e `POST /sales/:id/devolucao` respondem `409` quando a venda tem
NFC-e ou NFS-e valendo, ou enviada e ainda sem resposta. A mensagem diz o que fazer e quando
tentar de novo ([o fluxo](../../docs/arquitetura/fluxos.md#cancelamento-de-venda-com-nota-emitida)).

Depois de uma devolução parcial, a nota leva só o que ficou com o cliente. Se sobrou só
serviço, `POST /vendas/:id/nota` responde `400` e manda para a NFS-e; se sobrou só
mercadoria, a NFS-e manda para a NFC-e.

### O valor da devolução

`POST /sales/:id/devolucao` responde `refundCents`, a parte dos itens no que o cliente pagou,
já com o desconto da venda. Ele se divide em `paidBackCents` (sai do caixa) e
`uncollectedCents` (deixa de ser cobrado). Em `GET /sales` e `GET /sales/:id`:

| Campo                 | O que é                                                     |
| --------------------- | ----------------------------------------------------------- |
| `refundedAmountCents` | quanto o cliente já recebeu de volta. É o que a tela mostra |
| `returnedAmountCents` | o preço cheio do que voltou, antes do desconto da venda     |

## Webhooks

| Regra                                                        | Requisito                                                  |
| ------------------------------------------------------------ | ---------------------------------------------------------- |
| Verificar assinatura sobre o **corpo bruto**, antes do parse | [RNF-028](../../docs/produto/requisitos-nao-funcionais.md) |
| Responder 200 rápido e processar na fila                     | evita reentrega por timeout                                |
| Descartar entrega repetida pelo id do evento                 | [RNF-043](../../docs/produto/requisitos-nao-funcionais.md) |
| Nunca confiar no corpo sem assinatura válida                 | webhook forjado = estado inconsistente                     |

Reserializar o corpo antes de validar muda os bytes e a verificação falha —
use um parser que preserve o corpo bruto.

## Segurança

| Controle                                        | Requisito                                                  |
| ----------------------------------------------- | ---------------------------------------------------------- |
| Toda entrada validada por schema de `contracts` | [RNF-027](../../docs/produto/requisitos-nao-funcionais.md) |
| **Nenhuma rota aceita `companyId`** do cliente  | [princípio 8](../../docs/arquitetura/principios.md)        |
| Limite de requisições em autenticação e escrita | [RNF-026](../../docs/produto/requisitos-nao-funcionais.md) |
| Falha de login não revela se o usuário existe   | [RF-120](../../docs/produto/requisitos-funcionais.md)      |
| Erro nunca expõe stack, SQL ou dado interno     | [RNF-054](../../docs/produto/requisitos-nao-funcionais.md) |
| Recurso de outra empresa responde 404, não 403  | 403 confirma que existe                                    |

## Observabilidade

Log estruturado em JSON — [RNF-058](../../docs/produto/requisitos-nao-funcionais.md).

**`requestId`** vem do cabeçalho `x-request-id` quando o chamador manda um, e é
gerado quando não manda. Volta sempre na resposta, no mesmo cabeçalho — é o que
o suporte pede em vez de "deu erro".

O id que chega de fora só vale se for **UUID**; outro formato recebe um id nosso.
Aceitar o valor cru deixaria qualquer cliente escrever no nosso log: uma quebra de
linha forja uma entrada inteira, e um CPF iria parar no log e no Sentry.

**`companyId` e `userId`** entram no logger da requisição em `preHandler`,
depois que a autenticação resolve o principal. Enquanto `NR-014` não existe,
nada popula `request.principal` e o bind não acontece — log sem `companyId` é
melhor que log com um `companyId` inventado.

### Erros no Sentry

O erro inesperado (500) também vai para o Sentry, com o **mesmo** `requestId` da
resposta e do log — NR-401. Erro esperado (400, 401, 403, 404, 409, 429) não vai.

Rota que responde mesmo com a falha não passa pelo `error-handler` e relata por
conta própria, com `reportRequestError` de `src/plugins/error-reporting.ts`. São
quatro: o turno do WhatsApp, o aviso da Focus, o cadastro na Focus e o Asaas fora do
ar na assinatura. A ferramenta do Buddy que quebra chega por `agentFailureReporter`: a
resposta é 200, com um pedido de desculpas.

Falha em venda, nota ou cobrança, e taxa de 5xx acima de 2%, avisam também no Discord
do time ([`infra/README.md`](../../infra/README.md#alertas-no-discord-nr-405)).

O que sai é uma lista fechada, em
[`packages/observability`](../../packages/observability/README.md). Sem
`SENTRY_DSN`, nada é enviado e o resto funciona igual.

### Tempo de resposta

Toda requisição é medida, menos `/health` e `/health/live`, e uma parte vira traço no
Sentry (NR-407). `pnpm --filter @na-regua/api tempos-de-resposta` mostra o p95 de cada rota
e de cada provedor contra a meta. Caso de uso que grava dinheiro ou chama provedor é chamado
por `traced(...)`, para aparecer no traço com o nome dele. Detalhes em
[`packages/observability`](../../packages/observability/README.md#tempo-de-resposta-nr-407).

### Eventos de uso

O site e o app mandam o que a pessoa fez para `POST /usage-events`, e a api repassa ao
PostHog (NR-412). Antes do login só existe `POST /usage-events/anonymous`, para o cadastro
iniciado. Loja e pessoa são as da sessão, nunca as do corpo.

- **Só sai o que está na lista** de [`contracts`](../../packages/contracts/src/usage/usage-catalog.ts),
  a mesma que a política de privacidade publica. O filtro roda na entrada e de novo na saída.
- **O que o servidor sabe** (venda concluída, nota pedida) sai do próprio caso de uso, em `core`,
  pelo `usage` das dependências: depois de gravado, sem esperar, e uma vez só, mesmo que o PDV
  reenvie ou o webhook se repita. Vale para a tela e para o WhatsApp. A nota autorizada e a
  recusada saem também do worker.
- **Não é medida** a loja que pediu, a encerrada, nem o Super Admin dentro da loja. A
  conferência é no banco, a cada lote.
- **PostHog fora do ar** não atrasa nem quebra nada: o evento espera em memória e, sem
  resposta, é descartado.
- No PostHog, a pessoa (`distinct_id`) é a **loja**; quem usou vai em `user_id`. O porquê está em
  [`posthog-sink.ts`](../../packages/usage-events/src/posthog-sink.ts).

### Apagar os eventos da loja encerrada

`DELETE /admin/empresas/:id/eventos-de-uso`, só para Super Admin (NR-416). As regras estão em
[`delete-usage-events.ts`](../../packages/core/src/usage/delete-usage-events.ts), e a conversa
com o PostHog em [`posthog-private-api.ts`](src/usage-event-deletion/posthog-private-api.ts).

- **Uma loja por vez**, por uuid, e só com `deleted_at` preenchido há pelo menos uma hora. Se o
  perfil no PostHog responder por mais alguém, nada é apagado.
- **A fila daqui esvazia antes**: o PostHog só apaga o que recebeu até o pedido.
- **A falha é resposta 200**, com `deletion.status: "failed"` e o motivo: fica gravada, aparece na
  tela e pode ser repetida. A chave e o texto do PostHog não vão para o log nem para a resposta.
- **Aceito não é apagado**: o lote roda no fim de semana.
  `POST /admin/empresas/:id/eventos-de-uso/conferencia` pergunta se terminou.
- **Sem `POSTHOG_DELETION_KEY`** a lista abre com `isDeletionConfigured: false`. Não depende de
  `USAGE_EVENTS_ENABLED`: desligar o envio não apaga o que já foi.

### O que nunca entra no log

O Fastify não serializa cabeçalho nem corpo por padrão: registra só
`method`, `url`, `host` e `remoteAddress`. Essa é a primeira barreira, e é a
que de fato impede o `Authorization` de vazar.

A segunda é a lista de `redact` do pino, para quando algum log passar um
objeto adiante: senha, token, CPF, CNPJ, e-mail e telefone viram `[oculto]` —
[RNF-034](../../docs/produto/requisitos-nao-funcionais.md).

### Chamada a provedor externo

`withExternalCallLogging` mede a duração e, na falha, registra requisição e
resposta **mascaradas** — [RNF-059](../../docs/produto/requisitos-nao-funcionais.md).
Quando a integração quebra, a pergunta é sempre a mesma: o que mandamos, o que
voltou, quanto demorou.

O mascaramento decide pelo **nome da chave**, não pelo formato do valor: um CPF
sem pontuação é indistinguível de um número de pedido.

```ts
const cobranca = await withExternalCallLogging(request.log, {
  operation: 'pagmaxx.criarCobranca',
  request: entrada,
  run: () => gateway.criar(entrada),
})
```

> Hoje vive em `apps/api`. Quando o primeiro adapter existir, ele também vai
> precisar — e aí o mascaramento se muda para um pacote compartilhado, em vez
> de ser copiado.

## Variáveis de ambiente

`API_PORT`, `LOG_LEVEL`, `DATABASE_URL`, `REDIS_URL`, `JWT_SECRET`, `SENTRY_DSN`,
`SENTRY_ENVIRONMENT`, `SENTRY_TRACES_SAMPLE_RATE`, `DISCORD_ALERTS_WEBHOOK_URL`, `SENTRY_ORG_SLUG`, `USAGE_EVENTS_ENABLED`, `POSTHOG_PROJECT_KEY`,
`POSTHOG_HOST`, `POSTHOG_DELETION_KEY`, `POSTHOG_PROJECT_ID` e as dos adapters. Ver [`ambientes.md`](../../docs/engenharia/ambientes.md).

## Desenvolvimento

```bash
pnpm infra:up
pnpm --filter @na-regua/api dev
```
