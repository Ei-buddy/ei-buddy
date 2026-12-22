/** Fake WhatsApp para desenvolvimento e teste. Nao vai para producao — NR-318. */
export { startFakeMeta } from './fake-meta-server.js'
export type {
  DeliverOptions,
  FakeMeta,
  FakeMetaOptions,
  TextDelivery,
  WebhookDelivery,
} from './fake-meta-server.js'

export { graphError } from './graph-api.js'
export type { GraphReply, InterceptSend, PresenceSignal, SentMessage } from './graph-api.js'

export { newMessageId, textMessagePayload } from './webhook-payload.js'
export type { BusinessNumber, InboundText, TextMessagePayload } from './webhook-payload.js'
