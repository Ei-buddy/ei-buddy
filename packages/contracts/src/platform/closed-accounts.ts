import { z } from 'zod'

/**
 * As contas encerradas e o que falta apagar delas no PostHog — spec 014, FR-037,
 * NR-416.
 */

export const usageEventDeletionStatusSchema = z.enum([
  /** Pedido em andamento, ou interrompido no meio: se ficar assim, peca de novo. */
  'requested',
  'failed',
  /** Aceito. O PostHog apaga em lote, no fim de semana. */
  'queued',
  /** O PostHog conferiu que apagou. */
  'completed',
  /** A loja nunca teve evento la. */
  'nothing_found',
])
export type UsageEventDeletionStatus = z.infer<typeof usageEventDeletionStatusSchema>

export const usageEventDeletionFailureSchema = z.enum([
  /** Ainda havia evento desta loja na fila da api. */
  'events_in_transit',
  /** Chave recusada, vencida, sem o escopo, ou de outro projeto. */
  'unauthorized',
  'project_not_found',
  /** Fora do ar, lento ou com limite de chamadas. */
  'unavailable',
  'unexpected_answer',
  /** O perfil la responde por mais de um identificador: apagar levaria outra loja. */
  'shared_profile',
])
export type UsageEventDeletionFailure = z.infer<typeof usageEventDeletionFailureSchema>

export const closedAccountSchema = z.object({
  companyId: z.uuid(),
  companyName: z.string(),
  closedAt: z.string(),
  /** Antes disto ainda pode haver evento a caminho do PostHog. */
  deletableFrom: z.string(),
  /** Nulo = ninguem pediu ainda. */
  deletion: z
    .object({
      status: usageEventDeletionStatusSchema,
      failure: usageEventDeletionFailureSchema.nullable(),
      requestedAt: z.string(),
      /** Quem pediu por ultimo. */
      requestedBy: z.string(),
      completedAt: z.string().nullable(),
    })
    .nullable(),
})
export type ClosedAccount = z.infer<typeof closedAccountSchema>

export const closedAccountsOutputSchema = z.object({
  /** Falso = a api esta sem a chave que apaga. */
  isDeletionConfigured: z.boolean(),
  accounts: z.array(closedAccountSchema),
})
export type ClosedAccountsOutput = z.infer<typeof closedAccountsOutputSchema>

/** Uma loja, e so uma: nada de lista nem de filtro. */
export const closedAccountParamsSchema = z.strictObject({ id: z.uuid('Loja inválida.') })
