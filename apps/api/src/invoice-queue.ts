import type { AmbienteFiscal, IssueInvoiceRequest } from '@na-regua/contracts'
import type { InvoiceQueue } from '@na-regua/core'
import { queueTrace } from '@na-regua/observability/node'
import { Queue } from 'bullmq'
import type { Redis } from 'ioredis'
import { motivoDoErro } from '@na-regua/contracts'

/**
 * Produtor da fila de emissao — NR-042, RNF-004.
 *
 * A venda fecha sem esperar a SEFAZ: a api enfileira e responde. Quem fala com
 * o provedor e o worker, com espera crescente e fila de descarte.
 *
 * O nome da fila e repetido aqui em vez de importado de `apps/worker`: um app
 * nao importa o outro, e o acoplamento entre eles e o NOME no Redis, nao um
 * modulo TypeScript. Trocar o nome de um lado sem o outro quebraria — e o
 * comentario e o que faz alguem procurar o par.
 */
const FILA_DE_EMISSAO = 'invoice-issue'

/**
 * O id do job E o id da venda.
 *
 * E o que torna o pedido idempotente: o BullMQ ignora job com id repetido, entao
 * pedir a nota da mesma venda duas vezes nao cria dois jobs. Nota duplicada e
 * problema fiscal, e esta e a primeira das tres defesas — depois vem o `ref` do
 * provedor e a guarda em `db`.
 *
 * Prefixado pela empresa porque id de venda e unico por tabela, e a chave do
 * Redis e global. O ambiente entra pelo mesmo motivo da guarda (NR-264): a nota
 * de teste da venda nao pode segurar a de verdade.
 */
const jobId = (companyId: string, saleId: string, ambiente: AmbienteFiscal): string =>
  `${companyId}-${saleId}-${ambiente}`

export function createInvoiceQueue(
  connection: Redis,
  ambiente: AmbienteFiscal,
  /** So o teste muda: um prefixo proprio nunca encosta na fila de ninguem. */
  opcoes: { readonly prefix?: string } = {},
): InvoiceQueue {
  const fila = new Queue<IssueInvoiceRequest>(FILA_DE_EMISSAO, { connection, ...opcoes })

  /*
   * O BullMQ DUPLICA a conexao, e a copia nasce sem ouvinte de `error`.
   *
   * O cliente que chega aqui ja tem o dele (ver `getRedis`), mas o `Queue`
   * chama `.duplicate()` internamente e o clone comeca surdo. `EventEmitter` do
   * Node LANCA ao emitir `error` sem ouvinte, entao subir a api com o Redis
   * fora derrubava o processo aqui — depois de o cliente original ja ter
   * avisado educadamente que o Redis estava fora.
   *
   * Enfileirar sem Redis vai falhar de qualquer jeito, e falhar e o certo: a
   * nota nao saiu. O que nao pode e a api inteira cair junto — venda, cadastro
   * e login nao dependem de fila nenhuma.
   */
  fila.on('error', (erro: Error) => {
    console.warn(
      JSON.stringify({
        level: 40,
        msg: 'fila de emissao indisponivel — a nota nao sera enfileirada; ver /health',
        motivo: motivoDoErro(erro),
      }),
    )
  })

  return {
    enqueue: async (request: IssueInvoiceRequest) => {
      /*
       * O pedido leva o ambiente em que foi FEITO — NR-264. Um pedido de teste
       * que sobrou na fila nao pode sair como nota de verdade depois da virada:
       * o worker compara com o dele e descarta.
       */
      const pedido: IssueInvoiceRequest = { ...request, environment: ambiente }
      const id = jobId(request.companyId, request.saleId, ambiente)

      /*
       * O job que ja TERMINOU sai do caminho — NR-265.
       *
       * O BullMQ guarda o concluido por 24 h e o que falhou para sempre, e
       * enquanto ele esta la o id repetido e ignorado EM SILENCIO: a nota
       * recusada e corrigida nunca era enviada, e a que nao saiu porque a Focus
       * ficou fora do ar nunca mais podia ser pedida. O que ainda anda fica: e
       * ele que faz o segundo clique nao valer.
       */
      const anterior = await fila.getJob(id)
      if (anterior !== undefined) {
        const estado = await anterior.getState()
        if (estado === 'completed' || estado === 'failed') await anterior.remove()
      }

      await fila.add(FILA_DE_EMISSAO, pedido, {
        jobId: id,
        attempts: 5,
        backoff: { type: 'exponential', delay: 5_000 },
        removeOnComplete: { age: 24 * 3600, count: 1_000 },
        /*
         * Falha FICA na fila — RNF-062. Nota que nao saiu e dinheiro do lojista
         * pendurado com a Receita: some-la faria o problema desaparecer da tela
         * sem desaparecer da vida dele.
         */
        removeOnFail: false,
        ...queueTrace(),
      })

      /* O BullMQ ignora calado o id repetido, e devolve o pedido como se tivesse
         entrado. Quem entrou e o que ficou la. O pedido ja esta na fila: nao
         conseguir conferir nao pode virar erro para quem pediu. */
      const queued = await fila.getJob(id).catch(() => undefined)
      return queued === undefined || queued.data.requestedAt === pedido.requestedAt
    },
  }
}
