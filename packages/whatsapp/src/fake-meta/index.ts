/** Fake WhatsApp para desenvolvimento e teste. Nao vai para producao — NR-418. */
export { startFakeMeta } from './fake-meta-server.js'
export type {
  BatchDelivery,
  BatchOptions,
  DeliverOptions,
  FakeMeta,
  FakeMetaOptions,
  RefusalListener,
  TextDelivery,
  WebhookDelivery,
} from './fake-meta-server.js'

export { graphError } from './graph-api.js'
export type { GraphReply, InterceptSend, PresenceSignal, SentMessage } from './graph-api.js'

export type { InteractiveContent, InteractiveOption } from './interactive.js'

export { batchPayload, newMessageId, statusPayload, textMessagePayload } from './webhook-payload.js'
export type {
  BatchGrouping,
  BatchItem,
  BusinessNumber,
  InboundText,
  InteractiveReply,
  StatusUpdate,
  WebhookPayload,
} from './webhook-payload.js'
