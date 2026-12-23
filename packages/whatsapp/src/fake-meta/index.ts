/** Fake WhatsApp para desenvolvimento e teste. Nao vai para producao — NR-418. */
export { startFakeMeta } from './fake-meta-server.js'
export type {
  BatchDelivery,
  BatchOptions,
  DeliverOptions,
  FakeMeta,
  FakeMetaOptions,
  TextDelivery,
  WebhookDelivery,
} from './fake-meta-server.js'

export { graphError } from './graph-api.js'
export type { GraphReply, InterceptSend, PresenceSignal, SentMessage } from './graph-api.js'

export { batchPayload, newMessageId, statusPayload, textMessagePayload } from './webhook-payload.js'
export type {
  BatchGrouping,
  BatchItem,
  BusinessNumber,
  InboundText,
  StatusUpdate,
  WebhookPayload,
} from './webhook-payload.js'
