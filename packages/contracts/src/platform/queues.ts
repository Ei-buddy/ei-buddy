import { z } from 'zod'
import { idSchema } from '../common/primitives.js'

/**
 * As filas do sistema, para quem cuida dele — RNF-062, NR-275.
 *
 * Um pedido que falha cinco vezes (a nota que a Focus recusou por instabilidade,
 * o XML que nao baixou) fica guardado no Redis para sempre, e ate a NR-275
 * ninguem tinha como ve-lo: so o log do servidor sabia.
 */

/**
 * O nome no Redis, para o nome que se le. O worker confere, por teste, que toda
 * fila dele esta aqui: fila nova sem rotulo seria fila que ninguem enxerga.
 */
export const ROTULO_DA_FILA = {
  'invoice-issue': 'NFC-e: emissão',
  'invoice-resume': 'NFC-e: retomada',
  'service-invoice-issue': 'NFS-e: emissão',
  'service-invoice-check': 'NFS-e: consulta',
  'invoice-xml-archive': 'XML das notas',
  'subscription-sweep': 'Mensalidades',
  'low-stock-digest': 'Estoque baixo',
  'conversation-purge': 'Expurgo de conversas',
  'whatsapp-send': 'WhatsApp: envio',
  'charge-overdue': 'Cobrança automática',
  'bank-sync': 'Extrato bancário',
  'webhook-process': 'Avisos recebidos',
  'weekly-digest': 'Resumo da semana (time)',
} as const

export type NomeDeFila = keyof typeof ROTULO_DA_FILA

export const queueNameSchema = z.enum(Object.keys(ROTULO_DA_FILA) as [NomeDeFila, ...NomeDeFila[]])

export const platformQueueSchema = z.object({
  name: queueNameSchema,
  label: z.string(),
  waiting: z.number().int(),
  active: z.number().int(),
  /** Agendados e em espera entre uma tentativa e outra. */
  delayed: z.number().int(),
  failed: z.number().int(),
})

export type PlatformQueue = z.infer<typeof platformQueueSchema>

export const failedJobSchema = z.object({
  queue: queueNameSchema,
  queueLabel: z.string(),
  id: z.string(),
  /** De que loja e. Nulo nas rotinas que passam por todas. */
  companyId: z.string().nullable(),
  companyName: z.string().nullable(),
  /** O que a ultima tentativa respondeu. */
  reason: z.string(),
  attempts: z.number().int(),
  failedAt: z.string().nullable(),
})

export type FailedJob = z.infer<typeof failedJobSchema>

export const platformQueuesOutputSchema = z.object({
  queues: z.array(platformQueueSchema),
  /** Os que falharam, do mais novo para o mais velho. */
  failed: z.array(failedJobSchema),
})

export type PlatformQueuesOutput = z.infer<typeof platformQueuesOutputSchema>

/**
 * Tentar de novo, ou tirar da lista o que nao tem mais o que fazer.
 *
 * Descartar nao desfaz nada: a nota que nao saiu pode ser pedida de novo na
 * venda.
 */
export const resolveFailedJobsInputSchema = z
  .object({
    action: z.enum(['retry', 'discard']),
    jobs: z
      .array(z.object({ queue: queueNameSchema, id: idSchema }).strict())
      .min(1)
      .max(100),
  })
  .strict()

export type ResolveFailedJobsInput = z.infer<typeof resolveFailedJobsInputSchema>

/** `missing`: o pedido ja nao estava entre os que falharam. */
export const resolveFailedJobsOutputSchema = z.object({
  done: z.number().int(),
  missing: z.number().int(),
})

export type ResolveFailedJobsOutput = z.infer<typeof resolveFailedJobsOutputSchema>
