import type {
  CustomerChargeDraft,
  RecordCustomerChargeInput,
  ReceivableOutput,
} from '@na-regua/contracts'
import { AppError } from '../app-error.js'
import { assertCanWrite } from '../authorization.js'
import type { ExecutionContext } from '../context.js'
import type { ChargeLog, ReceivableQueries } from '../ports/receivable-repository.js'
import type { CompanyRepository, CustomerRepository } from '../ports/registration-repositories.js'
import type { UsageRecorder } from '../ports/usage-events.js'
import {
  contatoParaCobrar,
  textoDaCobrancaAoCliente,
  titulosAbertosDoCliente,
  type TituloAberto,
  type WhatsappConsentReader,
} from './cobranca-do-cliente.js'

export type ManualChargeDeps = {
  readonly receivables: ReceivableQueries
  readonly customers: Pick<CustomerRepository, 'findById'>
  readonly consents: WhatsappConsentReader
  readonly companies: Pick<CompanyRepository, 'findById'>
  readonly chargeLog: ChargeLog
  /** Conta o que aconteceu, depois de gravado — FR-030. Sem ela, nada e medido. */
  readonly usage?: UsageRecorder | undefined
}

/** Repetir a mesma cobranca dentro deste prazo e o segundo clique, e nao outra cobranca. */
const REPEATED_CHARGE_MS = 60_000

/**
 * A mensagem de cobranca pronta, para o lojista mandar do WhatsApp dele —
 * US-033, RF-068, RF-070.
 *
 * So prepara. Quem manda e o lojista, no aparelho dele, e por isso o registro e
 * outro passo (`recordManualCharge`): gravar aqui diria "cobrado" para quem so
 * abriu a janela e desistiu.
 */
export async function prepareManualCharge(
  deps: ManualChargeDeps,
  ctx: ExecutionContext,
  customerId: string,
  filtro: { readonly receivableId?: string | undefined } = {},
): Promise<CustomerChargeDraft> {
  assertCanWrite(ctx)

  const cliente = await deps.customers.findById(ctx.companyId, customerId)
  if (cliente === undefined) throw AppError.notFound('Cliente não encontrado.')

  const abertos = await titulosAbertosDoCliente(deps.receivables, ctx.companyId, customerId)
  const titulos =
    filtro.receivableId === undefined
      ? abertos
      : abertos.filter((t) => t.id === filtro.receivableId)
  if (titulos.length === 0) throw nadaEmAberto()

  const { phone } = await contatoParaCobrar(deps.consents, ctx.companyId, cliente)
  const loja = await deps.companies.findById(ctx.companyId)
  const ultima = cobrancaMaisRecente(titulos)

  return {
    customerId,
    customerName: cliente.name,
    phone,
    text: textoDaCobrancaAoCliente({
      customerName: cliente.name,
      storeName: loja?.tradeName,
      titulos,
    }),
    receivableIds: titulos.map((t) => t.id),
    totalCents: titulos.reduce((soma, t) => soma + t.amountCents, 0),
    lastChargedAt: ultima?.lastChargedAt ?? null,
    lastChargeChannel: ultima?.lastChargeChannel ?? null,
  }
}

/**
 * O lojista abriu a conversa: fica a data e o canal em cada titulo — RF-069.
 *
 * Nao confere o consentimento de novo. A conversa ja abriu, e recusar aqui nao
 * desfaz a mensagem: so faria a ficha dizer que ninguem cobrou. Confere, sim,
 * que os titulos sao deste cliente e continuam em aberto.
 */
export async function recordManualCharge(
  deps: ManualChargeDeps,
  ctx: ExecutionContext,
  customerId: string,
  input: RecordCustomerChargeInput,
): Promise<Pick<ReceivableOutput, 'lastChargedAt' | 'lastChargeChannel'>> {
  assertCanWrite(ctx)

  const abertos = await titulosAbertosDoCliente(deps.receivables, ctx.companyId, customerId)
  const receivableIds = abertos.map((t) => t.id).filter((id) => input.receivableIds.includes(id))
  if (receivableIds.length === 0) throw nadaEmAberto()

  const { previousAt } = await deps.chargeLog.recordCharge({
    companyId: ctx.companyId,
    receivableIds,
    channel: 'whatsapp_loja',
    at: ctx.now,
  })

  const isRepeated =
    previousAt !== null && ctx.now.getTime() - previousAt.getTime() < REPEATED_CHARGE_MS
  if (!isRepeated) deps.usage?.record(ctx, 'charge_sent')

  return { lastChargedAt: ctx.now.toISOString(), lastChargeChannel: 'whatsapp_loja' }
}

/* `conflict`, e nao `notFound`: o cliente existe, e o caso comum e o titulo ter
   sido baixado por outra pessoa com esta tela aberta. */
const nadaEmAberto = () =>
  AppError.conflict('Não há nada em aberto para cobrar. Atualize a lista e confira.')

function cobrancaMaisRecente(titulos: readonly TituloAberto[]): TituloAberto | undefined {
  return titulos
    .filter((t) => t.lastChargedAt !== null)
    .sort((a, b) => b.lastChargedAt!.localeCompare(a.lastChargedAt!))[0]
}
