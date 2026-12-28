import type { PaymentEvent, SettlementOutput } from '@na-regua/contracts'
import { Money } from '@na-regua/money'
import type { ExecutionContext } from '../context.js'
import type { CustomerChargeRepository } from '../ports/customer-charge-repository.js'
import type { SettlementTransaction } from '../ports/settlement-writers.js'
import { lancarBaixa, type SettleDeps } from '../settlements/settle.js'
import { settleOnce } from '../settlements/settle-once.js'
import { ATOR_DO_SISTEMA } from '../system-actor.js'
import { hojeDaLoja } from '../dia-no-fuso.js'

export type SettleCustomerChargeDeps = SettleDeps & {
  readonly charges: CustomerChargeRepository
}

export type ResultadoDaBaixa = {
  readonly status: 'settled' | 'ignored'
  readonly motivo: string
  /** Quantos titulos receberam baixa AGORA. Zero quando ignorado ou repetido. */
  readonly titulosBaixados: number
}

/**
 * O cliente pagou o link: os titulos cobertos recebem baixa — RF-068, RF-059.
 *
 * Fecha o caminho que a cobranca a distancia abria pela metade. O link saia
 * com uma referencia, e ate a NR-044 aquela referencia nao levava a lugar
 * nenhum: o pagamento entrava e o sistema seguia dizendo que o lojista tinha a
 * receber.
 *
 * ## Quatro travas contra baixa em dobro
 *
 * Dinheiro dado como recebido duas vezes e o pior defeito possivel aqui, e o
 * provedor reentrega avisos de proposito. Por isso:
 *
 * 1. a caixa de entrada (`webhook_events`) barra o mesmo `eventId` na rota;
 * 2. `status = 'pending'` e conferido aqui — uma cobranca ja paga nao recebe
 *    baixa de novo, nem por um aviso com id diferente;
 * 3. cada titulo da cobranca tem uma chave de baixa: dois avisos no MESMO
 *    instante passam pelas duas primeiras, e o segundo recebe aqui a baixa que
 *    o primeiro gravou (TRI-034);
 * 4. o indice unico de `provider_event_id` barra no banco, mesmo que as outras
 *    falhem.
 *
 * As quatro protegem o mesmo risco em camadas diferentes, e nenhuma torna a
 * outra dispensavel.
 *
 * ## Um titulo por transacao, de proposito
 *
 * A baixa de cada um audita e recalcula o saldo pelo caminho ja testado, e isso
 * vale mais que atomicidade entre titulos. Se a terceira falhar, as duas
 * primeiras estao baixadas e a cobranca NAO e marcada como paga — reexecutar
 * retoma de onde parou, porque a trava 3 reconhece as que ja entraram. Uma
 * transacao so para todos ainda prenderia varios titulos juntos.
 *
 * ## O que ja foi baixado a mao — NR-440, TRI-036
 *
 * O aviso pode chegar depois de a lojista baixar um dos titulos. Parar ali, como
 * antes, deixava os outros em aberto para quem ja pagou, e o provedor repetia o
 * aviso para sempre. Agora cada titulo recebe no maximo o que FALTA. O que sobrou
 * do pagamento nao vira baixa, e fica escrito onde a lojista ve: pode ser dinheiro
 * que entrou duas vezes.
 *
 * ## Sem usuario, com autoria declarada
 *
 * Quem "agiu" foi o cliente pagando, e nao alguem logado. O contexto usa o
 * `ATOR_DO_SISTEMA` e o canal `job`: a auditoria registra "sistema", que e a
 * verdade. Inventar o dono da loja faria a tela de auditoria dizer "Joao deu
 * baixa" numa baixa que o Joao nao deu.
 */
export async function settleCustomerCharge(
  deps: SettleCustomerChargeDeps,
  evento: PaymentEvent,
  companyId: string,
  agora: Date,
): Promise<ResultadoDaBaixa> {
  if (evento.externalReference === null) {
    return { status: 'ignored', motivo: 'Aviso sem referencia.', titulosBaixados: 0 }
  }

  const cobranca = await deps.charges.porReferencia(companyId, evento.externalReference)

  if (cobranca === undefined) {
    /* Cobranca que nao e nossa — feita a mao no painel do provedor, por
       exemplo. Nao e erro, e tratar como erro faria o provedor reentregar. */
    return { status: 'ignored', motivo: 'Cobrança desconhecida.', titulosBaixados: 0 }
  }

  if (cobranca.status !== 'pending') {
    return { status: 'ignored', motivo: 'Cobrança já baixada.', titulosBaixados: 0 }
  }

  const ctx: ExecutionContext = {
    companyId,
    userId: ATOR_DO_SISTEMA,
    role: 'owner',
    channel: 'job',
    requestId: `webhook:${evento.eventId}`,
    now: agora,
  }

  /* Data de calendario: a baixa acontece num DIA, e o instante do aviso passa
     por fuso. Mesmo criterio de `due-date.ts`. */
  const dia = hojeDaLoja(agora)

  let titulosBaixados = 0
  for (const titulo of cobranca.titulos) {
    /* So o que a cobranca decide. O dia e o id do aviso mudam de uma entrega para
       outra, e o dinheiro e o mesmo. */
    const content = {
      chargeId: cobranca.id,
      receivableId: titulo.receivableId,
      amountCents: titulo.amountCents,
    }
    const key = `customer-charge:${cobranca.id}:${titulo.receivableId}`
    const baixa = await settleOnce(deps.uow, ctx, { key, content }, (tx) =>
      settleWhatIsOpen(tx, ctx, { ...titulo, settledOn: dia, eventId: evento.eventId }),
    )
    if (baixa?.replayed === false) titulosBaixados++
  }

  await deps.charges.marcarPaga({
    companyId,
    chargeId: cobranca.id,
    providerEventId: evento.eventId,
    paidAt: agora,
  })

  return {
    status: 'settled',
    motivo: 'Títulos baixados pelo pagamento do link.',
    titulosBaixados,
  }
}

/** `undefined`: o titulo nao tinha mais o que receber. */
async function settleWhatIsOpen(
  tx: SettlementTransaction,
  ctx: ExecutionContext,
  paid: {
    readonly receivableId: string
    readonly amountCents: number
    readonly settledOn: string
    readonly eventId: string
  },
): Promise<SettlementOutput | undefined> {
  const title = await tx.findReceivable(ctx.companyId, paid.receivableId)
  const open =
    title === undefined || title.status === 'cancelled'
      ? 0
      : title.amountCents - title.settledAmountCents
  const amountCents = Math.max(0, Math.min(paid.amountCents, open))
  const reais = (cents: number) => Money.fromCents(cents).format()
  const excess =
    `O cliente pagou ${reais(paid.amountCents)} deste título pelo link, mas só faltava receber ` +
    `${reais(amountCents)}. Confira se o mesmo valor não entrou duas vezes.`

  if (amountCents < paid.amountCents) {
    await tx.record({
      companyId: ctx.companyId,
      entity: 'Receivable',
      entityId: paid.receivableId,
      action: 'updated',
      actorId: ctx.userId,
      channel: ctx.channel,
      occurredAt: ctx.now,
      before: null,
      after: { paymentLink: excess },
    })
  }
  if (amountCents === 0) return undefined

  const notes = `Pagamento do link enviado ao cliente (${paid.eventId}).`
  return lancarBaixa(tx, ctx, {
    kind: 'receivable',
    tituloId: paid.receivableId,
    amountCents,
    /* O meio e `pix` porque e o que o link entrega no fim — o provedor aceita
       boleto e cartao pelo mesmo link, e distinguir exigiria um campo que o aviso
       de pagamento nao traz hoje. Anotado na observacao para o lojista nao ficar
       sem saber de onde veio. */
    method: 'pix',
    bankAccount: null,
    settledOn: paid.settledOn,
    notes: amountCents < paid.amountCents ? `${notes} ${excess}` : notes,
  })
}
