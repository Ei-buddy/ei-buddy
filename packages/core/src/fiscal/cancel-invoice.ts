import {
  ErroDeIntegracao,
  type InvoiceIssueResult,
  type InvoiceRejection,
  LOCAL_REJECTION_CODES,
} from '@na-regua/contracts'
import { AppError } from '../app-error.js'
import { assertCanWrite } from '../authorization.js'
import type { ExecutionContext } from '../context.js'
import type { AuditTrail } from '../ports/audit-trail.js'
import type { InvoiceIssuer } from '../ports/invoice-issuer.js'
import type { SaleInvoiceState } from '../ports/sale-fiscal.js'

export type CancelInvoiceDeps = {
  readonly invoices: Pick<InvoiceIssuer, 'cancel' | 'consult'>
  readonly store: Pick<SaleInvoiceState, 'situationOf'> & {
    findBySale(
      companyId: string,
      saleId: string,
    ): Promise<{ readonly resultado: InvoiceIssueResult } | undefined>
    markCancelled(
      companyId: string,
      accessKey: string,
      cancellation: {
        readonly protocol: string
        readonly xml: string
        readonly cancelledAt: string
      },
    ): Promise<void>
  }
  readonly audit: AuditTrail
}

/**
 * Prazo de cancelamento da NFC-e — RF-051.
 *
 * Trinta minutos depois da autorizacao, que e o prazo da NFC-e na maior parte
 * das UFs. Recusar AQUI, antes de transmitir, poupa uma rejeicao certa da SEFAZ
 * e da a orientacao que ela nao da.
 */
export const PRAZO_DE_CANCELAMENTO_MINUTOS = 30

/**
 * Cancela a nota da venda — RF-050, RF-051, US-024.
 *
 * E o passo que faltava antes do estorno e da devolucao: os dois recusam venda
 * com nota valida, porque estornar o estoque com a nota valendo na SEFAZ deixa
 * os dois lados divergentes. O adapter marca a nota como cancelada na guarda
 * quando a SEFAZ confirma — dali em diante a venda pode ser estornada.
 *
 * Rejeicao da SEFAZ e resultado, e volta como erro de validacao com a frase
 * dela: o lojista precisa saber o motivo para decidir o que fazer.
 *
 * Antes de responder que nao deu, o provedor diz como a nota esta (NR-441): a
 * SEFAZ pode ter cancelado e a resposta ter se perdido, ou alguem ter cancelado
 * no painel dele. Sem isto a nota ficaria "autorizada" aqui para sempre, e a venda
 * sem estorno.
 */
export async function cancelSaleInvoice(
  deps: CancelInvoiceDeps,
  ctx: ExecutionContext,
  input: { readonly saleId: string; readonly reason: string },
): Promise<{ readonly cancelledAt: string; readonly protocol: string }> {
  assertCanWrite(ctx)

  const nota = await deps.store.findBySale(ctx.companyId, input.saleId)
  if (nota === undefined || nota.resultado.status === 'rejected') {
    const situation = await deps.store.situationOf(ctx.companyId, input.saleId)
    if (situation?.status === 'processing') {
      throw AppError.conflict(
        'A NFC-e ainda está em processamento, e só dá para cancelar depois que a SEFAZ responder. ' +
          'Nada foi alterado.',
      )
    }
    throw AppError.notFound('Esta venda não tem nota fiscal válida para cancelar.')
  }

  if (nota.resultado.status === 'contingency') {
    throw AppError.conflict(
      'A nota ainda está em contingência, sem autorização da SEFAZ. Espere a autorização ' +
        'para cancelar. Nada foi alterado.',
    )
  }

  const chave = nota.resultado.accessKey
  const autorizadaHa = ctx.now.getTime() - new Date(nota.resultado.issuedAt).getTime()
  const cancelledThere = () => cancellationAtProvider(deps, ctx, input.saleId, chave)
  if (autorizadaHa > PRAZO_DE_CANCELAMENTO_MINUTOS * 60_000) {
    const late = await cancelledThere()
    if (late !== undefined) return settle(late)
    throw AppError.conflict(
      `Passou o prazo de ${PRAZO_DE_CANCELAMENTO_MINUTOS} minutos para cancelar a NFC-e. ` +
        'Fora do prazo, o caminho é uma nota de devolução — fale com o seu contador. ' +
        'Nada foi alterado.',
    )
  }

  return settle(
    await cancelOrConfirm(
      () =>
        deps.invoices.cancel({
          companyId: ctx.companyId,
          accessKey: chave,
          reason: input.reason,
          requestedAt: ctx.now.toISOString(),
        }),
      cancelledThere,
    ),
  )

  async function settle(done: { readonly protocol: string; readonly cancelledAt: string }) {
    await deps.audit.record({
      companyId: ctx.companyId,
      entity: 'Sale',
      entityId: input.saleId,
      action: 'updated',
      actorId: ctx.userId,
      channel: ctx.channel,
      occurredAt: ctx.now,
      before: { invoice: 'authorized', accessKey: chave },
      after: { invoice: 'cancelled', protocol: done.protocol, reason: input.reason },
    })
    return { cancelledAt: done.cancelledAt, protocol: done.protocol }
  }
}

/** A NFC-e que o provedor diz cancelada, ja guardada assim. `undefined`: ela continua valendo. */
async function cancellationAtProvider(
  deps: CancelInvoiceDeps,
  ctx: ExecutionContext,
  saleId: string,
  accessKey: string,
): Promise<{ readonly protocol: string; readonly cancelledAt: string } | undefined> {
  const { companyId } = ctx
  const found = await answerOrSilence(() => deps.invoices.consult({ companyId, saleId }))
  if (found?.status !== 'cancelled') return undefined

  /* O protocolo e a prova perante a SEFAZ: sem ele a nota nao se da por cancelada. */
  if (found.protocol === undefined) {
    throw AppError.conflict(
      'A NFC-e já foi cancelada, mas o emissor de notas ainda não mandou o protocolo da SEFAZ. ' +
        'Espere um minuto e tente de novo.',
    )
  }

  const cancellation = {
    protocol: found.protocol,
    xml: found.xml ?? '',
    cancelledAt: ctx.now.toISOString(),
  }
  await deps.store.markCancelled(companyId, accessKey, cancellation)
  return cancellation
}

/** Sem resposta tambem na consulta: vale o que o cancelamento respondeu. */
export async function answerOrSilence<T>(ask: () => Promise<T>): Promise<T | undefined> {
  try {
    return await ask()
  } catch (error) {
    if (error instanceof ErroDeIntegracao) return undefined
    throw error
  }
}

type Refusal = { readonly status: 'rejected'; readonly rejection: InvoiceRejection }

/**
 * Cancela, e diante de falha ou recusa pergunta pela nota antes de responder —
 * NR-441, TRI-095. A mesma regra para a NFC-e e para a NFS-e.
 */
export async function cancelOrConfirm<
  Answer extends { readonly status: 'cancelled' } | Refusal,
  Found,
>(
  cancel: () => Promise<Answer>,
  confirm: () => Promise<Found | undefined>,
): Promise<Exclude<Answer, Refusal> | Found> {
  let refusal: InvoiceRejection | undefined
  let failure: ErroDeIntegracao | undefined
  try {
    const answer = await cancel()
    if (answer.status !== 'rejected') return answer as Exclude<Answer, Refusal>
    refusal = answer.rejection
  } catch (error) {
    if (!(error instanceof ErroDeIntegracao)) throw error
    failure = error
  }

  /* Recusa por dado invalido e nossa, e nada foi transmitido. */
  if (refusal?.code !== LOCAL_REJECTION_CODES.validation) {
    const found = await confirm()
    if (found !== undefined) return found
  }

  if (refusal === undefined) return comProvedor(() => Promise.reject(failure))
  throw AppError.validation(refusal.message, [{ path: 'reason', message: refusal.message }])
}

/**
 * Provedor fora do ar, com alguem esperando na tela — NR-265.
 *
 * Na fila a falha sobe e o job tenta de novo; aqui quem tenta de novo e a
 * pessoa, e "erro interno" nao diz isso a ela. Nao afirma que nada mudou: o
 * pedido pode ter chegado e so a resposta ter se perdido.
 */
export async function comProvedor<T>(chamada: () => Promise<T>): Promise<T> {
  try {
    return await chamada()
  } catch (erro) {
    if (!(erro instanceof ErroDeIntegracao)) throw erro
    throw AppError.conflict(
      'O emissor de notas não respondeu agora. Espere um minuto, atualize a venda e tente de novo.',
    )
  }
}
