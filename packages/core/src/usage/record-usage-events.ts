import {
  USAGE_EVENTS,
  usageEventInputSchema,
  type AnonymousUsageEventInput,
  type UsageEventBatchInput,
  type UsageEventBatchOutput,
  type UsageEventInput,
  type UsageEventNameFrom,
  type UsageEventRecord,
  type UsageEventRejection,
} from '@na-regua/contracts'
import type { ExecutionContext } from '../context.js'
import type { UsageEventSink, UsageMeasurement, UsageSubject } from '../ports/usage-events.js'

export type UsageEventsDeps = {
  readonly usageEvents: UsageEventSink
  readonly usageMeasurement: UsageMeasurement
}

type Review = { readonly event: UsageEventInput } | { readonly rejection: UsageEventRejection }

function rejectionOf(input: unknown): UsageEventRejection {
  const name = (input as { name?: unknown } | null)?.name
  if (typeof name !== 'string' || !Object.hasOwn(USAGE_EVENTS, name)) return 'unknown_event'
  const { origin } = USAGE_EVENTS[name as keyof typeof USAGE_EVENTS]
  return origin === 'screen' ? 'invalid_fields' : 'not_accepted_here'
}

function review(input: unknown): Review {
  const parsed = usageEventInputSchema.safeParse(input)
  return parsed.success ? { event: parsed.data } : { rejection: rejectionOf(input) }
}

const toRecord = (
  { ageMs, ...event }: UsageEventInput | AnonymousUsageEventInput,
  subject: UsageSubject | { readonly companyId: null; readonly userId: null },
  now: Date,
): UsageEventRecord => ({
  ...event,
  ...subject,
  occurredAt: new Date(now.getTime() - ageMs),
})

/**
 * Repassa o lote que a tela mandou — FR-026.
 *
 * Um evento ruim e recusado sozinho. A resposta nao diz se a loja e medida: para
 * a tela, medir ou nao e a mesma coisa.
 */
export async function recordUsageEvents(
  deps: UsageEventsDeps,
  ctx: ExecutionContext,
  input: UsageEventBatchInput,
): Promise<UsageEventBatchOutput> {
  const reviews = input.events.map(review)
  const events = reviews.flatMap((r) => ('event' in r ? [r.event] : []))
  const rejected = reviews.flatMap((r, index) =>
    'rejection' in r ? [{ index, reason: r.rejection }] : [],
  )

  const subject: UsageSubject = { companyId: ctx.companyId, userId: ctx.userId }
  const canSend =
    events.length > 0 &&
    deps.usageEvents.isOn &&
    (await deps.usageMeasurement.isMeasured(subject, ctx.now))
  if (canSend) {
    events.forEach((event) => deps.usageEvents.send(toRecord(event, subject, ctx.now)))
  }

  return { accepted: events.length, rejected }
}

/** O cadastro iniciado, antes do login: sem loja e sem pessoa — FR-031. */
export function recordAnonymousUsageEvent(
  deps: Pick<UsageEventsDeps, 'usageEvents'>,
  input: AnonymousUsageEventInput,
  now: Date,
): void {
  deps.usageEvents.send(toRecord(input, { companyId: null, userId: null }, now))
}

/**
 * O que o servidor sabe, como a venda concluida — FR-030. Vale para todo canal,
 * inclusive o WhatsApp.
 *
 * Nunca rejeita, para poder ser chamado sem `await` depois de a operacao dar
 * certo: medir nao pode derrubar nem atrasar uma venda.
 */
export async function recordServerUsageEvent(
  deps: UsageEventsDeps,
  subject: UsageSubject,
  name: UsageEventNameFrom<'server'>,
  now: Date,
  /** Quando a pessoa pediu, se foi antes. Ver `UsageMoment`. */
  requestedAt: Date = now,
): Promise<void> {
  if (!deps.usageEvents.isOn) return
  try {
    if (!(await deps.usageMeasurement.isMeasured(subject, requestedAt))) return
    deps.usageEvents.send({ ...subject, name, platform: 'server', occurredAt: now })
  } catch {
    /* Sem saber se a loja pediu para nao ser medida, nao se mede. */
  }
}
