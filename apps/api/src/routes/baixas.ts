import {
  reverseSettlementInputSchema,
  settlePayableInputSchema,
  settleReceivableInputSchema,
} from '@na-regua/contracts'
import {
  type ListSettlementsDeps,
  listSettlements,
  reverseSettlement,
  type SettleDeps,
  settlePayable,
  settleReceivable,
} from '@na-regua/core'
import { traced } from '@na-regua/observability/node'
import type { FastifyInstance } from 'fastify'
import { requireContext } from '../plugins/execution-context.js'
import { LIMITE_DE_ESCRITA } from '../plugins/rate-limit.js'
import { validate } from '../plugins/validate.js'

/**
 * Baixa e estorno de titulo — NR-029, RF-063 a RF-067.
 *
 * Estas rotas faltavam. `core` tinha os tres casos de uso desde a NR-029, com
 * teste contra falso, e `db` ganhou a implementacao agora — mas sem rota o
 * lojista nao tinha por onde dar baixa numa conta. A operacao mais diaria do
 * financeiro existia no repositorio e nao no produto.
 *
 * A verificacao de papel fica em `core` (`assertCanWrite`), e nao aqui: senao o
 * canal WhatsApp (NR-060) daria a mesma baixa sem ela.
 *
 * As duas baixas aceitam `idempotency-key`, como a venda — TRI-035. Opcional: o
 * aplicativo antigo nao manda. 201 na baixa nova, 200 na que ja tinha entrado.
 */

export type BaixasDeps = SettleDeps & ListSettlementsDeps

export function registerBaixasRoutes(app: FastifyInstance, deps: BaixasDeps): void {
  /**
   * Baixa em conta a pagar — RF-063.
   *
   * `POST` numa subcolecao do titulo, e nao `PATCH` no titulo. A baixa e um
   * FATO novo — uma linha na trilha — e o saldo do titulo e consequencia dela.
   * Um `PATCH status=settled` deixaria o saldo mudado sem registro de quando,
   * de quanto e de qual conta saiu o dinheiro.
   */
  app.post(
    '/contas-a-pagar/:id/baixas',
    { config: { rateLimit: LIMITE_DE_ESCRITA } },
    async (request, reply) => {
      const ctx = requireContext(request)
      const { id } = request.params as { id: string }

      /* O id vem do CAMINHO; o do corpo e ignorado. Aceitar os dois abriria
         espaco para discordarem, e a baixa cairia em outro titulo. */
      const input = validate(settlePayableInputSchema, {
        ...(request.body as Record<string, unknown>),
        payableId: id,
      })

      const baixa = await traced(settlePayable)(deps, ctx, input)
      return reply.code(baixa.replayed ? 200 : 201).send(baixa)
    },
  )

  /**
   * Baixa em recebivel — RF-064.
   *
   * Separada da de pagar porque as duas guardam coisas diferentes: aqui entra
   * COMO o cliente pagou, la entra de qual conta saiu. E esta mexe no fiado do
   * cliente (RF-013), que a outra nao toca.
   */
  app.post(
    '/contas-a-receber/:id/baixas',
    { config: { rateLimit: LIMITE_DE_ESCRITA } },
    async (request, reply) => {
      const ctx = requireContext(request)
      const { id } = request.params as { id: string }

      const input = validate(settleReceivableInputSchema, {
        ...(request.body as Record<string, unknown>),
        receivableId: id,
      })

      const baixa = await traced(settleReceivable)(deps, ctx, input)
      return reply.code(baixa.replayed ? 200 : 201).send(baixa)
    },
  )

  /**
   * O historico de baixas de um titulo — RF-067.
   *
   * Nao e enfeite: o estorno endereca a BAIXA, e sem esta rota a tela nao tinha
   * de onde tirar o id. O botao de estornar existia e chamava um falso.
   *
   * Duas rotas e nao uma com `?tipo=`, porque baixa de pagar e de receber moram
   * em tabelas diferentes e o id de um titulo a pagar nunca e o de um a receber.
   * O caminho ja diz qual e — um parametro repetiria a informacao e abriria
   * espaco para os dois discordarem.
   */
  app.get('/contas-a-pagar/:id/baixas', async (request) => {
    const ctx = requireContext(request)
    const { id } = request.params as { id: string }

    return listSettlements(deps, ctx, { tipo: 'payable', tituloId: id })
  })

  app.get('/contas-a-receber/:id/baixas', async (request) => {
    const ctx = requireContext(request)
    const { id } = request.params as { id: string }

    return listSettlements(deps, ctx, { tipo: 'receivable', tituloId: id })
  })

  /**
   * Estorno — RF-067.
   *
   * `POST` de uma baixa NEGATIVA, e nao `DELETE` da original. O passado nao se
   * apaga: quem confere o caixa do dia precisa ver que houve uma baixa e um
   * estorno, e nao um buraco onde a baixa estava.
   *
   * A rota nao diz se o titulo e a pagar ou a receber. Quem estorna tem o id da
   * baixa na mao e nao sabe — nem precisa saber — em qual tabela ela mora.
   */
  app.post(
    '/baixas/:id/estorno',
    { config: { rateLimit: LIMITE_DE_ESCRITA } },
    async (request, reply) => {
      const ctx = requireContext(request)
      const { id } = request.params as { id: string }

      const input = validate(reverseSettlementInputSchema, {
        ...(request.body as Record<string, unknown>),
        settlementId: id,
      })

      return reply.code(201).send(await traced(reverseSettlement)(deps, ctx, input))
    },
  )
}
