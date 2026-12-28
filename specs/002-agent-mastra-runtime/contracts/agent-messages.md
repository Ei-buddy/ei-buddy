# Contract: POST /agent/messages

**Feature**: NR-060 · **Package**: `apps/api` + `@na-regua/contracts`  
**Schema canônico**: `agentMessageInputSchema` / `agentReplySchema` em `packages/contracts/src/agent/message.ts`

## Purpose

Harness de engenharia para exercitar `processMessage` sem WhatsApp. Mesmo contrato de mensagem que o webhook futuro deverá alimentar.

## Availability

| Ambiente                                 | Comportamento                                                   |
| ---------------------------------------- | --------------------------------------------------------------- |
| `NODE_ENV !== 'production'`              | Disponível se runtime configurado (`fake` ou `mastra`+chave)    |
| `production` + `AGENT_PROVIDER=fake`     | **503** AGENT_NOT_CONFIGURED                                    |
| `production` + harness sem canal produto | Tratar como indisponível ao lojista; eng. via NR-121/113 depois |
| Runtime ausente                          | **503** com motivo claro                                        |

## Auth

- Sessão autenticada da **fixture** (owner de teste criado pelo desenvolvedor).
- `companyId` / `userId` / `role` vêm do contexto de execução — **nunca** do body.
- Conta real de produto / produção não é o público deste endpoint nesta fatia.

## Request

```http
POST /agent/messages
Content-Type: application/json
Cookie: <session fixture>
```

```json
{
  "text": "quanto vendi hoje?"
}
```

O toque no botão de uma proposta diz qual é ela:

```json
{
  "text": "Sim, pode confirmar.",
  "confirmationId": "7f6d0b1e-…"
}
```

| Campo          | Regras                                                                                                            |
| -------------- | ----------------------------------------------------------------------------------------------------------------- |
| text           | string trim, min 1, max 4000; opcional só com `image`                                                             |
| image          | opcional; ver `agentImageInputSchema`                                                                             |
| confirmationId | opcional, 1 a 100 caracteres: o `confirmationId` da resposta que tinha o botão. Texto digitado não manda (NR-427) |

O texto digitado diz qual proposta a tela mostra com botões, ou `null` se não mostra
nenhuma (TRI-093):

```json
{
  "text": "pode",
  "visibleConfirmationId": null
}
```

| Campo                 | Regras                                                                                                                                                           |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| visibleConfirmationId | opcional, 1 a 100 caracteres ou `null`. É uma pista da tela: só é comparado com a proposta aberta de quem fala, e nunca busca outra. Ausente = aplicativo antigo |

O corpo é `.strict()`: campo desconhecido é 400. Por isso a api vai ao ar antes
do site e do app que mandam `confirmationId` e `visibleConfirmationId`. Ao voltar
uma versão, a ordem é a inversa: a api por último.

## Response 200

```json
{
  "kind": "answer",
  "text": "1 venda. Bruto R$ 49,90. …"
}
```

| kind           | Quando                                               |
| -------------- | ---------------------------------------------------- |
| `answer`       | Leitura executada ou recusa/texto final              |
| `confirmation` | Proposta pendente (`confirmationId` presente)        |
| `clarify`      | Args inválidos / desambiguação                       |
| `unknown`      | Intenção fora do catálogo → lista capacidades atuais |
| `ignored`      | (reservado)                                          |

### Ciclo de confirmação

1. Mutação/envio → `kind: confirmation` + texto da proposta.
2. Cliente envia nova mensagem `"sim"` / `"não"` / ambíguo.
3. Aceite → executa tool → `answer`. Recusa/expiração → `answer` sem efeito.

**A qual proposta o aceite responde** (NR-427, TRI-032, TRI-093):

| Situação                                                         | Resposta                                                                                                   |
| ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `confirmationId` da proposta aberta                              | Segue para o aceite                                                                                        |
| `confirmationId` de outra, com uma aberta                        | Nada é gravado; `confirmation` com o que houve com a antiga e a proposta aberta de novo                    |
| `confirmationId` de outra, sem nenhuma aberta                    | Nada é gravado; `answer` com o que houve: já registrada (e o quê), vencida ou fechada                      |
| Texto exato do botão, sem `confirmationId`, e só uma proposta    | Segue para o aceite (aplicativo antigo)                                                                    |
| Texto exato do botão, sem `confirmationId`, e outra sem resposta | Nada é gravado; `answer` diz qual está aberta e pede para escrever `pode gravar`                           |
| Aceite digitado, `visibleConfirmationId` da proposta aberta      | Segue para o aceite                                                                                        |
| Aceite digitado, `visibleConfirmationId` `null` ou de outra      | Nada é gravado; `confirmation` com a proposta aberta: ela se perdeu no caminho, ou a tela recarregou       |
| Aceite digitado, sem `visibleConfirmationId`                     | Vale se a api respondeu com a proposta antes (aplicativo antigo); senão, nada é gravado e a proposta volta |

**Depois de gravar, a resposta diz o que foi gravado.** Se o modelo cai ao
escrever, o texto é montado do resultado da gravação e nunca pede para tentar de
novo. Falha no meio da gravação responde que não se sabe se entrou e manda
conferir. Repetir o mesmo `confirmationId` devolve o que já foi registrado e não
grava outra vez.

## Errors

| HTTP | code                 | Motivo                                       |
| ---- | -------------------- | -------------------------------------------- |
| 401  | …                    | Sem sessão                                   |
| 429  | …                    | Rate limit de escrita                        |
| 503  | AGENT_NOT_CONFIGURED | Sem runtime / fake em prod / config inválida |
| 400  | VALIDATION           | Body fora do schema                          |

**Sem resposta não é recusa** (TRI-056). Prazo esgotado, conexão que cai e 5xx sem
`AGENT_NOT_CONFIGURED` querem dizer que o turno pode continuar no servidor, e gravar.
Quem chama diz que não sabe se chegou e orienta a repetir o MESMO envio: o toque com o
mesmo `confirmationId` ou a mesma mensagem. Pedido repetido vira outra proposta e fecha
a anterior; aceite repetido grava uma vez só. Site e app esperam 45 s.

## Idempotency

Venda pelo agent usa `idempotencyKey` derivado de `agent:${requestId}` na composition (já esboçado). Reenvio HTTP do mesmo requestId não deve duplicar venda se o core respeitar a chave.

## Out of scope neste contrato

- Upload de certificado/OFX (recusa só por texto).
- Streaming / SSE.
- Multipart arquivo (RF-109 dívida).

Harness Studio (NR-121): rotas `/api/agents/*` do adapter Fastify — agent
`studio-harness`, tool `process_message` → o mesmo `processMessage`. Ver
[studio-harness.md](../../003-studio-harness/contracts/studio-harness.md).
Este contrato (`POST /agent/messages`, `channel: 'app'`) **não** muda com ele.
