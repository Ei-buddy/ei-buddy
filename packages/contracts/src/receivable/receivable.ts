import { z } from 'zod'
import { idSchema } from '../common/primitives.js'
import { porGrupoSchema } from '../payable/payable.js'

/**
 * Conta a receber — glossario `Receivable`. RF-064, RF-065, RF-066.
 *
 * Espelha `payable` de proposito, mas NAO e o mesmo tipo. As duas listas
 * respondem perguntas simetricas e guardam coisas diferentes:
 *
 * - a pagar tem `supplier` em texto livre e conta do plano; a receber tem
 *   `customerId`, porque o cliente e cadastro e o fiado dele depende disso;
 * - a receber tem bruto E liquido (RF-063): o que cai na conta ja sem a tarifa
 *   da adquirente. Guardar so o bruto obrigaria a recalcular a tarifa na
 *   leitura, com a tabela de hoje sobre venda de ontem;
 * - a receber tem parcela N de M, que credito parcelado cria e conta a pagar
 *   nao tem.
 *
 * Unir os dois num tipo so significaria metade dos campos nulos em cada uso.
 */

export const receivableStatusSchema = z.enum(['open', 'partially_settled', 'settled', 'cancelled'])

export type ReceivableStatus = z.infer<typeof receivableStatusSchema>

/**
 * Todo recebivel de cartao comeca assim. Quem deve esse dinheiro e a
 * OPERADORA, e nao o cliente, que ja pagou no balcao: a ficha nao o lista como
 * divida, e o botao "Cobrar" nao aparece nele.
 */
export const PREFIXO_RECEBIVEL_DE_CARTAO = 'Cartao de '

/**
 * O titulo como a pessoa le: "Cartão de crédito 1/3" — NR-296. No banco ele fica
 * sem acento, porque o prefixo acima e a MARCA que separa a divida da operadora
 * da divida do cliente, e milhares de linhas ja foram gravadas com ela. As duas
 * ultimas sao das vendas gravadas antes de o texto sair em portugues.
 */
export const nomeDoRecebivel = (description: string): string =>
  description
    .replace(/^Cartao de credito/u, 'Cartão de crédito')
    .replace(/^Cartao de debito/u, 'Cartão de débito')
    .replace(/^Recebimento em cash$/u, 'Recebimento em dinheiro')
    .replace(/^Recebimento em pix$/u, 'Recebimento em Pix')

/**
 * Por onde a cobranca saiu — RF-069.
 *
 * - `whatsapp_loja`: o lojista abriu a conversa no WhatsApp dele, com o texto
 *   pronto. O sistema ve a conversa abrir; quem aperta "enviar" e ele.
 * - `whatsapp_eibuddy`: o assistente mandou pelo numero do EiBuddy.
 */
export const chargeChannelSchema = z.enum(['whatsapp_loja', 'whatsapp_eibuddy'])

export type ChargeChannel = z.infer<typeof chargeChannelSchema>

export const receivableOutputSchema = z.object({
  id: idSchema,
  /** Nulo em recebivel avulso (RF-065), que nao vem de venda. */
  saleId: idSchema.nullable(),
  customerId: idSchema.nullable(),
  /**
   * O nome do cliente, junto.
   *
   * Vem na mesma consulta e nao numa segunda chamada: a lista mostra o nome em
   * toda linha, e busca-lo por recebivel daria uma ida ao banco por linha.
   * Nulo quando a venda foi sem identificar o cliente, que o balcao permite.
   */
  customerName: z.string().nullable(),
  description: z.string(),
  /** Bruto. */
  amountCents: z.number().int(),
  /** Liquido previsto: o que cai na conta ja sem a tarifa — RF-063. */
  netAmountCents: z.number().int(),
  settledAmountCents: z.number().int(),
  dueDate: z.string(),
  /** Parcela N de M, em credito parcelado — RF-038. */
  installmentNumber: z.number().int(),
  installmentCount: z.number().int(),
  status: receivableStatusSchema,
  createdAt: z.string(),
  /** A ultima cobranca deste titulo ao cliente — RF-069. Nulo = nunca cobrado. */
  lastChargedAt: z.string().nullable(),
  lastChargeChannel: chargeChannelSchema.nullable(),
})

export type ReceivableOutput = z.infer<typeof receivableOutputSchema>

/** Filtro da lista de contas a receber: `?cliente=` traz so as pendencias dele. */
export const receivablesFilterSchema = z
  .object({
    cliente: idSchema.optional(),
    porGrupo: porGrupoSchema,
  })
  .strict()

export type ReceivablesFilter = z.infer<typeof receivablesFilterSchema>

/**
 * A mensagem de cobranca pronta para o lojista mandar — RF-068, RF-069.
 *
 * `?titulo=` cobra um titulo so; sem ele, tudo o que o cliente tem em aberto.
 */
export const customerChargeDraftQuerySchema = z.object({ titulo: idSchema.optional() }).strict()

export const customerChargeDraftSchema = z.object({
  customerId: idSchema,
  customerName: z.string(),
  phone: z.string(),
  text: z.string(),
  /** Os titulos que a mensagem cita: e deles que se registra a cobranca. */
  receivableIds: z.array(idSchema),
  totalCents: z.number().int(),
  /** A mais recente entre eles — a tela avisa quem ja cobrou hoje. */
  lastChargedAt: z.string().nullable(),
  lastChargeChannel: chargeChannelSchema.nullable(),
})

export type CustomerChargeDraft = z.infer<typeof customerChargeDraftSchema>

/** O lojista abriu a conversa com a mensagem: registra data e canal — RF-069. */
export const recordCustomerChargeInputSchema = z
  .object({ receivableIds: z.array(idSchema).min(1).max(200) })
  .strict()

export type RecordCustomerChargeInput = z.infer<typeof recordCustomerChargeInputSchema>
