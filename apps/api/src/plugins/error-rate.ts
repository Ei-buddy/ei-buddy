import type { FastifyInstance } from 'fastify'
import type { criarTaxaDeErros } from '../sinais.js'

/**
 * Conta as respostas e avisa quando a taxa de 5xx passa do limite — RNF-061.
 *
 * Quem avisa e a api, e nao o vigia externo: a janela e de cinco minutos, e ele
 * passa a cada vinte. Um pico entre duas voltas nao apareceria para ninguem.
 */
export function registerErrorRate(
  app: FastifyInstance,
  rate: ReturnType<typeof criarTaxaDeErros>,
  onHigh: () => void,
): void {
  app.addHook('onResponse', async (_request, reply) => {
    rate.contar(reply.statusCode)
    if (reply.statusCode >= 500 && rate.ler() === 'alta') onHigh()
  })
}
