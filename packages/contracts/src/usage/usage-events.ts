import { z } from 'zod'
import {
  MOBILE_SCREENS,
  USAGE_EVENT_NAMES,
  usageEventNamesFrom,
  WEB_SCREENS,
} from './usage-catalog.js'

export * from './usage-catalog.js'

/**
 * O que entra e o que sai como evento de uso — spec 014, FR-026 e FR-028.
 *
 * Nenhum campo aceita texto livre: nome, tela e plataforma saem de listas, e a
 * versao so tem formato de versao. Empresa e usuario nao fazem parte da entrada:
 * vem da sessao.
 */

/** O bastante para juntar uns segundos de uso numa chamada. */
export const MAX_USAGE_EVENTS_PER_BATCH = 20
/** Mais velho que isso e fila esquecida: sem internet, o evento e descartado. */
export const MAX_USAGE_EVENT_AGE_MS = 10 * 60 * 1_000

/**
 * O commit inteiro ou `1.2.3`, e nada parecido com isso: um CPF so com digitos
 * tambem passaria por commit abreviado.
 */
const appVersionSchema = z.string().regex(/^([0-9a-f]{40}|\d{1,2}\.\d{1,2}\.\d{1,3})$/)

/**
 * Ha quanto tempo aconteceu, e nao a hora: relogio de celular erra, e o servidor
 * faz a conta com o dele.
 */
const ageMsSchema = z.number().int().min(0).max(MAX_USAGE_EVENT_AGE_MS).default(0)

const eventFromScreen = <Name extends z.ZodType<string>>(name: Name) =>
  z.discriminatedUnion('platform', [
    z.strictObject({
      name,
      platform: z.literal('web'),
      screen: z.enum(WEB_SCREENS),
      appVersion: appVersionSchema.optional(),
      ageMs: ageMsSchema,
    }),
    z.strictObject({
      name,
      platform: z.literal('mobile'),
      screen: z.enum(MOBILE_SCREENS),
      appVersion: appVersionSchema.optional(),
      ageMs: ageMsSchema,
    }),
  ])

/** Um evento da tela, com a sessao aberta. */
export const usageEventInputSchema = eventFromScreen(z.enum(usageEventNamesFrom('screen')))
export type UsageEventInput = z.infer<typeof usageEventInputSchema>

/** O unico evento aceito antes do login — FR-031. */
export const anonymousUsageEventInputSchema = eventFromScreen(
  z.enum(usageEventNamesFrom('anonymous')),
)
export type AnonymousUsageEventInput = z.infer<typeof anonymousUsageEventInputSchema>

/**
 * O lote. Cada evento e conferido sozinho, em `core`, para um ruim nao derrubar
 * os outros. O que vier ao lado de `events`, inclusive empresa e usuario, e
 * ignorado.
 */
export const usageEventBatchInputSchema = z.object({
  events: z.array(z.unknown()).min(1).max(MAX_USAGE_EVENTS_PER_BATCH),
})
export type UsageEventBatchInput = z.infer<typeof usageEventBatchInputSchema>

export const usageEventRejectionSchema = z.enum([
  /** O nome nao esta no catalogo. */
  'unknown_event',
  /** Esta no catalogo, mas quem o registra e o servidor, ou a rota de antes do login. */
  'not_accepted_here',
  /** Campo a mais, faltando ou fora da lista. */
  'invalid_fields',
])
export type UsageEventRejection = z.infer<typeof usageEventRejectionSchema>

/** O recusado e apontado pela posicao, e nunca repetido: ele pode citar alguem. */
export const usageEventBatchOutputSchema = z.object({
  accepted: z.number().int(),
  rejected: z.array(z.object({ index: z.number().int(), reason: usageEventRejectionSchema })),
})
export type UsageEventBatchOutput = z.infer<typeof usageEventBatchOutputSchema>

/**
 * O evento pronto para sair — a LISTA DO QUE PODE SAIR para o PostHog.
 *
 * Quem envia confere com este schema de novo, na saida: o que nao couber aqui nao
 * vai, tenha vindo da tela ou do nosso codigo.
 */
export const usageEventRecordSchema = z
  .strictObject({
    name: z.enum(USAGE_EVENT_NAMES),
    occurredAt: z.date(),
    /** `server` = registrado pela api; nao houve tela. */
    platform: z.enum(['web', 'mobile', 'server']),
    screen: z.enum([...WEB_SCREENS, ...MOBILE_SCREENS]).optional(),
    appVersion: appVersionSchema.optional(),
    /** Nulo so antes do login. */
    companyId: z.uuid().nullable(),
    /** Nulo tambem quando o servidor age sem pessoa, como na nota autorizada. */
    userId: z.uuid().nullable(),
  })
  .refine(({ name, companyId }) => (companyId === null) === (name === 'signup_started'))
  .refine(({ companyId, userId }) => companyId !== null || userId === null)
export type UsageEventRecord = z.infer<typeof usageEventRecordSchema>

/** O pedido para nao ser medida, que vale para a loja inteira — FR-032. */
export const usageMeasurementSchema = z.strictObject({ isMeasured: z.boolean() })
export type UsageMeasurementSetting = z.infer<typeof usageMeasurementSchema>
