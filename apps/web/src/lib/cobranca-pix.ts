/**
 * Uma cobranca por Pix, como a tela do QR a recebe — `CobrancaPix`.
 *
 * O codigo vem SEMPRE pronto do provedor. A tela so o desenha.
 */
export type PixCharge = {
  chargeId: string
  /** Payload "copia e cola" — e o conteudo que vira o QR Code. */
  payload: string
  /** Timestamp (ms) em que o codigo expira. */
  expiresAt: number
  amount: number
  planName: string
}

export type PixChargeStatus = 'pending' | 'paid' | 'expired'

/**
 * Falha que a propria tela sabe explicar: a mensagem vai para quem esta
 * pagando. As outras (rede, defeito nosso) viram o texto generico.
 */
export class ErroDaCobranca extends Error {}
