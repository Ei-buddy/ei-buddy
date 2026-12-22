import { pedir, type Resultado } from './http'

/** Cobrar o cliente pelo WhatsApp da loja — US-033, RF-068 a RF-070. */

export type CanalDaCobranca = 'whatsapp_loja' | 'whatsapp_eibuddy'

export type UltimaCobranca = {
  /** ISO. Nulo = nunca cobrado. */
  lastChargedAt: string | null
  lastChargeChannel: CanalDaCobranca | null
}

export type RascunhoDaCobranca = UltimaCobranca & {
  customerId: string
  customerName: string
  phone: string
  text: string
  receivableIds: string[]
  totalCents: number
}

/**
 * Copia de `PREFIXO_RECEBIVEL_DE_CARTAO` do contrato (o bundler nao resolve
 * valores dele); o teste confere que as duas nao se separam.
 */
export const PREFIXO_DE_CARTAO = 'Cartao de '

/** Copia de `nomeDoRecebivel` do contrato, pelo mesmo motivo. */
export const nomeDoRecebivel = (description: string): string =>
  description
    .replace(/^Cartao de credito/u, 'Cartão de crédito')
    .replace(/^Cartao de debito/u, 'Cartão de débito')
    .replace(/^Recebimento em cash$/u, 'Recebimento em dinheiro')
    .replace(/^Recebimento em pix$/u, 'Recebimento em Pix')

/**
 * Da para cobrar este titulo do cliente? Parcela de cartao nao: ele ja pagou na
 * maquininha, e quem deve a loja e a operadora.
 */
export const daParaCobrar = (titulo: {
  customerId: string | null
  description: string
  status: string
}): boolean =>
  titulo.customerId !== null &&
  (titulo.status === 'open' || titulo.status === 'partially_settled') &&
  !titulo.description.startsWith(PREFIXO_DE_CARTAO)

const rota = (clienteId: string) => `/api/clientes/${encodeURIComponent(clienteId)}`

/** A mensagem pronta. Sem `tituloId`, cobra tudo o que o cliente tem em aberto. */
export const prepararCobranca = (
  clienteId: string,
  tituloId?: string,
): Promise<Resultado<RascunhoDaCobranca>> =>
  pedir(
    `${rota(clienteId)}/cobranca${tituloId === undefined ? '' : `?titulo=${encodeURIComponent(tituloId)}`}`,
  )

/**
 * Registra que a conversa abriu com a cobranca.
 *
 * `keepalive`: no celular, abrir o WhatsApp tira a pessoa da pagina, e sem isto
 * o navegador cancelaria o pedido no meio.
 */
export const registrarCobranca = (
  clienteId: string,
  receivableIds: string[],
): Promise<Resultado<UltimaCobranca>> =>
  pedir(`${rota(clienteId)}/cobrancas`, {
    method: 'POST',
    body: JSON.stringify({ receivableIds }),
    keepalive: true,
  })

export const ROTULO_DO_CANAL: Record<CanalDaCobranca, string> = {
  whatsapp_loja: 'WhatsApp da loja',
  whatsapp_eibuddy: 'assistente do EiBuddy',
}

/**
 * "Cobrado hoje às 14:32 pelo WhatsApp da loja" — `null` quando nunca cobrou.
 *
 * O dia e o de quem esta olhando, e nao o UTC do servidor: as 21h de Sao Paulo
 * ja sao o dia seguinte la.
 */
export function descreverUltimaCobranca(
  { lastChargedAt, lastChargeChannel }: UltimaCobranca,
  agora = new Date(),
): string | null {
  if (lastChargedAt === null || lastChargeChannel === null) return null
  const quando = new Date(lastChargedAt)
  const canal = ROTULO_DO_CANAL[lastChargeChannel]
  const doisDigitos = (n: number) => String(n).padStart(2, '0')
  const hora = `${doisDigitos(quando.getHours())}:${doisDigitos(quando.getMinutes())}`
  const ontem = new Date(agora)
  ontem.setDate(ontem.getDate() - 1)

  const dia =
    quando.toDateString() === agora.toDateString()
      ? `hoje às ${hora}`
      : quando.toDateString() === ontem.toDateString()
        ? `ontem às ${hora}`
        : `em ${doisDigitos(quando.getDate())}/${doisDigitos(quando.getMonth() + 1)}/${quando.getFullYear()}`
  return `Cobrado ${dia} pelo ${canal}`
}

/** Ja cobrou hoje? A tela avisa antes de cobrar a mesma pessoa outra vez. */
export const cobradoHoje = (iso: string | null, agora = new Date()): boolean =>
  iso !== null && new Date(iso).toDateString() === agora.toDateString()
