# Contract: ConfirmationStore

**Feature**: NR-061 · **Packages**: `@na-regua/core` (porta) · `@na-regua/db` (Postgres) · `@na-regua/agent` (consumidor + fake in-memory)

A porta substitui `InMemoryConfirmations` na composição da API. O contrato HTTP `POST /agent/messages` ganhou `confirmationId` opcional no pedido (NR-427). O envelope da tool `process_message` (Studio) **não muda** — ver [002 agent-messages](../../002-agent-mastra-runtime/contracts/agent-messages.md) e [003 studio-harness](../../003-studio-harness/contracts/studio-harness.md).

## Purpose

Guardar a proposta de ação sensível até aceite, recusa ou expiração, **sobrevivendo a reinício** do processo, isolada por loja.

## Operations

```ts
type ConfirmationDecision = 'accepted' | 'rejected' | 'expired'

type PendingConfirmation = {
  readonly id: string
  readonly companyId: string
  readonly conversationKey: string
  readonly toolId: string
  readonly args: unknown
  readonly summary: string
  readonly expiresAt: Date
  readonly deliveredAt?: Date // ausente = não se sabe se chegou (NR-427)
}

type ConfirmationOutcome = {
  readonly status: 'recorded' | 'not_recorded' | 'declined'
  readonly facts: readonly string[]
}

type DecidedConfirmation = {
  readonly id: string
  readonly summary: string
  readonly decision: ConfirmationDecision
  readonly decidedAt: Date
  readonly outcome?: ConfirmationOutcome // ausente numa aceita = não se sabe se gravou
}

type ConfirmationStore = {
  put(pending: PendingConfirmation): Promise<void>
  getOpen(
    companyId: string,
    conversationKey: string,
    now: Date,
  ): Promise<PendingConfirmation | undefined>
  resolve(companyId: string, id: string, decision: ConfirmationDecision): Promise<boolean>
  markDelivered(companyId: string, id: string, deliveredAt: Date): Promise<void>
  recordOutcome(companyId: string, id: string, outcome: ConfirmationOutcome): Promise<void>
  listDecided(
    companyId: string,
    conversationKey: string,
    since: Date,
  ): Promise<readonly DecidedConfirmation[]>
}
```

`now` em `getOpen` **não** filtra expiradas: devolve a aberta mesmo com `expiresAt <= now`, para o laço emitir a mensagem de expiração.

## Invariants

| #   | Regra                                                                                                |
| --- | ---------------------------------------------------------------------------------------------------- |
| 1   | `put` / `getOpen` / `resolve` rodam com tenant = `companyId` da assinatura                           |
| 2   | Loja B não obtém pendência da loja A (`undefined`, nunca payload)                                    |
| 3   | `put` na mesma `conversationKey` encerra a aberta anterior como `rejected` (não executa)             |
| 4   | `resolve` em id inexistente, já resolvido ou de outra loja é no-op (não lança, não vaza)             |
| 5   | Linha resolvida permanece (`resolved_at` + `decision`); sem DELETE                                   |
| 6   | Fake in-memory obedece 2–5 e 7–9 em processo único; **não** prova 1 nem reinício — isso é o Postgres |
| 7   | `markDelivered` só vale na aberta e guarda a primeira entrega; decidida ou de outra loja é no-op     |
| 8   | `recordOutcome` só vale na decidida; aberta ou de outra loja é no-op                                 |
| 9   | `listDecided` devolve só a conversa pedida, da mais nova para a mais antiga, no máximo 50            |

## Mapping SQL

| Campo da porta     | `confirmations`                            |
| ------------------ | ------------------------------------------ |
| id                 | `id`                                       |
| companyId          | `company_id`                               |
| conversationId     | `conversation_id` (via stub; ver identity) |
| toolId             | `action`                                   |
| args, summary, key | `payload` jsonb                            |
| expiresAt          | `expires_at`                               |
| deliveredAt        | `payload.deliveredAt` (ISO-8601)           |
| outcome            | `payload.outcome`                          |
| (aberta)           | `resolved_at IS NULL`                      |
| decision           | `decision`                                 |

## Ciclo no laço

1. Tool `mutatesValue` → `put` → reply `kind: confirmation`.
2. Próxima mensagem: `getOpen`.
3. O canal entrega a resposta → `markDelivered`.
4. `sim` no prazo, escrito depois da entrega (ou o botão da própria proposta) →
   `resolve(accepted)` → `execute` catálogo → `core` → `recordOutcome`.
   Sem entrega, ou na dúvida → nada é gravado, e a proposta é mostrada de novo.
5. `não` / ambíguo → `resolve(rejected)` → `answer` sem efeito.
6. Expirada → `resolve(expired)`; se a mensagem for pedido novo, reprocessa.

## Out of scope

- HITL Mastra (`requireToolApproval`, `approveToolCall`).
- Histórico `messages` (NR-062).
- Exportação LGPD da tabela (NR-031/086).
