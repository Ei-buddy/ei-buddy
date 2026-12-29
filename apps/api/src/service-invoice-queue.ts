import type { ServiceInvoiceRequest } from '@na-regua/contracts'
import type { ServiceInvoiceQueue } from '@na-regua/core'
import { queueTrace } from '@na-regua/observability/node'
import { Queue } from 'bullmq'
import type { Redis } from 'ioredis'
import { motivoDoErro } from '@na-regua/contracts'

/**
 * A fila de envio da NFS-e nacional — NR-241. O worker consome.
 *
 * O `jobId` leva o instante do pedido, e nao so a venda: a nota rejeitada e
 * pedida de novo depois da correcao, e um id repetido faria o BullMQ ignorar o
 * segundo envio (ele guarda os concluidos por 24 h). Dois cliques no mesmo
 * instante nao chegam aqui: o caso de uso so enfileira quem abriu o pedido.
 */
const FILA = 'service-invoice-issue'
/** A mesma fila em que o worker agenda as consultas — `QUEUES.serviceInvoiceCheck`. */
const FILA_DE_CONSULTA = 'service-invoice-check'

export function createServiceInvoiceQueue(connection: Redis): ServiceInvoiceQueue {
  const fila = new Queue(FILA, { connection })
  const consultas = new Queue(FILA_DE_CONSULTA, { connection })

  for (const f of [fila, consultas]) {
    f.on('error', (erro: Error) => {
      console.warn(
        JSON.stringify({
          level: 40,
          msg: 'fila da NFS-e indisponivel — o pedido nao sera enfileirado; ver /health',
          motivo: motivoDoErro(erro),
        }),
      )
    })
  }

  return {
    enqueueIssue: async (request: ServiceInvoiceRequest) => {
      await fila.add(FILA, request, {
        jobId: `${request.companyId}-${request.saleId}-nfse-${Date.parse(request.requestedAt)}`,
        attempts: 5,
        backoff: { type: 'exponential', delay: 5_000 },
        removeOnComplete: { age: 24 * 3600, count: 1_000 },
        removeOnFail: false,
        ...queueTrace(),
      })
    },
    /*
     * A consulta avulsa do aviso da Focus — NR-245. Sem `jobId`, como as do
     * worker: dois avisos da mesma nota sao duas consultas, e a segunda acha a
     * nota fora de "processando" e nao faz nada.
     */
    enqueueCheck: async (check, delayMs) => {
      await consultas.add(FILA_DE_CONSULTA, check, {
        delay: delayMs,
        attempts: 3,
        backoff: { type: 'exponential', delay: 5_000 },
        removeOnComplete: { age: 24 * 3600, count: 1_000 },
        removeOnFail: { age: 7 * 24 * 3600 },
        ...queueTrace(),
      })
    },
  }
}
