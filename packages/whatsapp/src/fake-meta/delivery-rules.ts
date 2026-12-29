import { graphError, type GraphReply, type SentMessage } from './graph-api.js'

/**
 * Quando a Meta recusa um envio bem formado — NR-419.
 *
 * Codigos conferidos em 22/12/2026:
 * https://developers.facebook.com/documentation/business-messaging/whatsapp/support/error-codes
 *
 * A Meta recusa na resposta do envio ou depois, por webhook. Aqui e sempre na
 * resposta; a recusa tardia se entrega com `deliver` e `statusPayload`.
 */

const SERVICE_WINDOW_MS = 24 * 60 * 60 * 1000

export type DeliveryRules = {
  /** O numero escreveu para nos: a janela dele recomeca naquele instante. */
  recordInbound(phone: string, at: Date): void
  removeFromWhatsApp(phone: string): void
  returnToWhatsApp(phone: string): void
  limitSends(remaining: number | undefined): void
  advanceTime(ms: number): void
  /** A recusa da Meta, ou `undefined` se a mensagem sai. */
  refusalFor(message: SentMessage): GraphReply | undefined
}

export function createDeliveryRules(): DeliveryRules {
  const lastInboundAt = new Map<string, number>()
  const withoutWhatsApp = new Set<string>()
  let remainingSends = Number.POSITIVE_INFINITY
  let elapsedMs = 0

  function isWindowOpen(phone: string): boolean {
    const last = lastInboundAt.get(phone)
    return last !== undefined && Date.now() + elapsedMs - last <= SERVICE_WINDOW_MS
  }

  return {
    recordInbound: (phone, at) => {
      /* No mesmo relogio de `isWindowOpen`: `at` nao sabe do tempo adiantado. */
      const adjusted = at.getTime() + elapsedMs
      /* Mensagem antiga que chega depois nao encurta a janela. */
      lastInboundAt.set(phone, Math.max(lastInboundAt.get(phone) ?? 0, adjusted))
    },
    removeFromWhatsApp: (phone) => {
      withoutWhatsApp.add(phone)
    },
    returnToWhatsApp: (phone) => {
      withoutWhatsApp.delete(phone)
    },
    limitSends: (remaining) => {
      remainingSends = remaining ?? Number.POSITIVE_INFINITY
    },
    advanceTime: (ms) => {
      elapsedMs += ms
    },
    refusalFor: ({ to }) => {
      if (withoutWhatsApp.has(to)) return graphError(400, 131026, 'Message undeliverable')
      if (!isWindowOpen(to)) return graphError(400, 131047, 'Re-engagement message')
      if (remainingSends <= 0) return graphError(429, 130429, 'Rate limit hit')
      remainingSends -= 1
      return undefined
    },
  }
}
