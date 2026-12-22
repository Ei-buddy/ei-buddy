import { Money } from '@na-regua/money'
import { AppError } from '../app-error.js'
import type { ReceivableQueries } from '../ports/receivable-repository.js'
import { PREFIXO_RECEBIVEL_DE_CARTAO } from '@na-regua/contracts'

/**
 * As regras de cobrar um cliente, num lugar so — RF-068 a RF-070.
 *
 * Ha dois caminhos: o assistente, que manda pelo numero do EiBuddy
 * (`send-customer-charge`), e o botao "Cobrar", que abre o WhatsApp da loja com
 * o texto pronto (`manual-charge`). O que se cobra, de quem se pode cobrar e o
 * que a mensagem diz tem de ser igual nos dois.
 */

/**
 * Consentimento de WhatsApp do cliente — RF-016, RF-070.
 *
 * Fora de `CustomerOutput` de proposito: a ficha publica nao expoe o instante
 * do aceite, e inventar o campo la mudaria o contrato da tela. Quem dispara
 * cobranca precisa do fato; quem lista cliente, nao.
 */
export type WhatsappConsent = {
  readonly optedInAt: Date | null
  readonly optedOutAt: Date | null
}

export type WhatsappConsentReader = {
  of(companyId: string, customerId: string): Promise<WhatsappConsent>
}

export type TituloAberto = {
  /* O id do recebivel: e por ele que a baixa do link (RF-068) e o registro da
     ultima cobranca (RF-069) acham o titulo. */
  readonly id: string
  /** O que FALTA receber, ja sem as baixas parciais. */
  readonly amountCents: number
  readonly dueDate: string
  readonly description: string
  readonly lastChargedAt: string | null
  readonly lastChargeChannel: 'whatsapp_loja' | 'whatsapp_eibuddy' | null
}

/**
 * O que o cliente deve.
 *
 * Parcela de cartao fica de fora: o cliente ja pagou na maquininha, e quem deve
 * a loja e a operadora. Ate a NR-271 ela entrava, e quem comprou no credito
 * recebia uma cobranca do que nao devia.
 */
export async function titulosAbertosDoCliente(
  receivables: ReceivableQueries,
  companyId: string,
  customerId: string,
): Promise<readonly TituloAberto[]> {
  const abertos = await receivables.list(companyId, {
    status: ['open', 'partially_settled'],
    customerId,
  })
  return abertos
    .filter((r) => !r.description.startsWith(PREFIXO_RECEBIVEL_DE_CARTAO))
    .map((r) => ({
      id: r.id,
      amountCents: r.amountCents - r.settledAmountCents,
      dueDate: r.dueDate,
      description: r.description,
      lastChargedAt: r.lastChargedAt,
      lastChargeChannel: r.lastChargeChannel,
    }))
    .filter((t) => t.amountCents > 0)
}

/**
 * Pode mandar mensagem para este cliente? — RF-070, RNF-032.
 *
 * Devolve o telefone e o instante do aceite, ou recusa dizendo o que fazer.
 * "Nunca se manifestou" e "pediu para parar" sao recusas diferentes: a primeira
 * se resolve pedindo o aceite, a segunda proibe pedir de novo.
 */
export async function contatoParaCobrar(
  consents: WhatsappConsentReader,
  companyId: string,
  cliente: { readonly id: string; readonly phone: string | null },
): Promise<{ readonly phone: string; readonly optedInAt: Date }> {
  if (cliente.phone === null || cliente.phone === '') {
    throw AppError.validation(
      'Este cliente não tem telefone cadastrado. Inclua o número no cadastro para enviar a cobrança.',
    )
  }

  const consentimento = await consents.of(companyId, cliente.id)
  if (consentimento.optedOutAt !== null) {
    throw AppError.forbidden('Este cliente pediu para não receber mensagens. Nada foi enviado.')
  }
  if (consentimento.optedInAt === null) {
    throw AppError.forbidden(
      'Este cliente ainda não autorizou mensagens. Peça o aceite dele e registre na ficha do cliente antes de cobrar.',
    )
  }
  return { phone: cliente.phone, optedInAt: consentimento.optedInAt }
}

/**
 * O que o cliente le: valor, vencimento e origem de cada titulo — RF-068.
 *
 * Diz de que loja e. A mensagem do assistente sai do numero do EiBuddy, que o
 * cliente nao conhece, e cobranca de numero desconhecido parece golpe.
 */
export function textoDaCobrancaAoCliente(input: {
  readonly customerName: string
  readonly storeName?: string | undefined
  /* So o que a frase usa. Exigir o `id` aqui obrigaria quem quer apenas
     formatar um texto a carregar um identificador que a frase nunca le. */
  readonly titulos: readonly Pick<TituloAberto, 'amountCents' | 'dueDate' | 'description'>[]
  readonly paymentLinkUrl?: string | undefined
}): string {
  const loja = input.storeName === undefined ? '' : ` Quem fala é ${input.storeName}.`
  const linha = (t: (typeof input.titulos)[number]) =>
    `${Money.fromCents(t.amountCents).format()} com vencimento em ${formatarDia(t.dueDate)} (${t.description})`

  const [unico, ...outros] = input.titulos
  const total = input.titulos.reduce((soma, t) => soma + t.amountCents, 0)
  /* Varios titulos viram lista, com o total: uma frase com quatro valores e
     quatro datas ninguem confere. */
  const divida =
    unico !== undefined && outros.length === 0
      ? `Passando para lembrar do valor em aberto de ${linha(unico)}.`
      : `Passando para lembrar dos valores em aberto:\n` +
        `${input.titulos.map((t) => `• ${linha(t)}`).join('\n')}\n` +
        `Total: ${Money.fromCents(total).format()}.`

  const link =
    input.paymentLinkUrl === undefined
      ? ''
      : ` Se preferir, dá para pagar por aqui: ${input.paymentLinkUrl}`
  return (
    `Olá, ${input.customerName}!${loja} ${divida}${link}\n` +
    'Qualquer dúvida, é só responder por aqui.'
  )
}

/** `AAAA-MM-DD` para `DD/MM/AAAA`: divida antiga sem o ano parece deste ano. */
function formatarDia(iso: string): string {
  const [ano, mes, dia] = iso.split('-')
  return `${dia}/${mes}/${ano}`
}
