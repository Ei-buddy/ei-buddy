import {
  anonymizeCustomerInputSchema,
  type ExportManifest,
  NOME_DA_COLECAO,
} from '@na-regua/contracts'
import {
  type AnonymizeDeps,
  anonymizeCustomer,
  type ExportDeps,
  exportCompanyData,
} from '@na-regua/core'
import type { FastifyInstance } from 'fastify'
import type { PacoteDeExportacao } from '../pacote-de-exportacao.js'
import { requireContext } from '../plugins/execution-context.js'
import { LIMITE_DE_ESCRITA } from '../plugins/rate-limit.js'
import { validate } from '../plugins/validate.js'

/**
 * Direitos do titular — NR-086, RF-125, RF-127, RF-128, LGPD art. 18.
 *
 * Estas rotas faltavam inteiras. `core` tinha os dois casos de uso desde a
 * NR-031, com teste contra falso, e nada os expunha: o lojista nao conseguia
 * levar os dados dele para outro sistema nem atender um pedido de exclusao.
 * Direito com codigo escrito e sem caminho continua sendo direito nao atendido.
 *
 * Quem pode o que fica em `core` — exportar e de `owner` e `accountant`,
 * anonimizar e so de `owner` —, e nao aqui. Se ficasse no handler, o canal
 * WhatsApp nao aplicaria, e e contra ele que a ADR-0002 escreveu a regra do
 * segundo canal: uma mensagem que devolve a base inteira e o pior caso de um
 * numero roubado.
 */

/**
 * A exportacao recebe uma FABRICA de pacote, e nao um pacote.
 *
 * Um pacote compartilhado entre requisicoes faria duas exportacoes simultaneas
 * escreverem no mesmo arquivo — e o resultado nao seria erro, seria um arquivo
 * com dados de duas lojas dentro.
 */
export type PrivacidadeDeps = Omit<ExportDeps, 'sink'> &
  AnonymizeDeps & {
    readonly criarPacote: (carimbo: Date) => PacoteDeExportacao
  }

/**
 * O que veio no pacote, como `[nome, quantidade]` por colecao.
 *
 * No cabecalho porque o corpo e o arquivo, e a tela mostra a lista para a
 * pessoa conferir se veio tudo. `encodeURIComponent` porque cabecalho HTTP nao
 * leva acento.
 */
export const CABECALHO_DO_CONTEUDO = 'x-exportacao-conteudo'

export function registerPrivacidadeRoutes(app: FastifyInstance, deps: PrivacidadeDeps): void {
  /**
   * Exportar tudo — RF-125, RF-126.
   *
   * `POST` e nao `GET`: a exportacao GRAVA uma linha na trilha de auditoria.
   * `GET` prometeria leitura sem efeito, e um pre-carregador de navegador
   * dispararia exportacoes da base inteira.
   *
   * O limite de escrita vale: e a operacao mais cara do sistema, e repeti-la em
   * rajada e uma forma de derrubar o banco com uma credencial valida.
   */
  app.post(
    '/privacidade/exportacoes',
    { config: { rateLimit: LIMITE_DE_ESCRITA } },
    async (request, reply) => {
      const ctx = requireContext(request)
      const pacote = deps.criarPacote(ctx.now)

      let manifest: ExportManifest
      let arquivo: Awaited<ReturnType<PacoteDeExportacao['abrir']>>
      try {
        manifest = (await exportCompanyData({ ...deps, sink: pacote }, ctx)).manifest
        arquivo = await pacote.abrir()
      } catch (erro) {
        await pacote.descartar()
        throw erro
      }

      const conteudo = manifest.collections.map((c) => [NOME_DA_COLECAO[c.name], c.rows])
      const dia = manifest.generatedAt.slice(0, 10)

      return reply
        .header('content-type', 'application/zip')
        .header('content-length', arquivo.tamanho)
        .header('content-disposition', `attachment; filename="eibuddy-dados-${dia}.zip"`)
        .header('cache-control', 'no-store')
        .header(CABECALHO_DO_CONTEUDO, encodeURIComponent(JSON.stringify(conteudo)))
        .send(arquivo.fluxo)
    },
  )

  /**
   * Anonimizar um cliente — RF-127, RF-128.
   *
   * `POST` numa subcolecao do cliente, e nao `DELETE` nele. O titular pediu
   * exclusao e recebe anonimizacao: o `id` fica, as vendas ficam, os campos
   * pessoais somem. `DELETE` prometeria que a linha deixou de existir, o que
   * seria mentir para o titular e quebrar os totais de periodos fechados.
   *
   * O id vem do CAMINHO; o do corpo e ignorado. Aceitar os dois abriria espaco
   * para discordarem, e a anonimizacao cairia em outra pessoa — numa operacao
   * que nao tem como desfazer.
   */
  app.post(
    '/clientes/:id/anonimizacao',
    { config: { rateLimit: LIMITE_DE_ESCRITA } },
    async (request, reply) => {
      const ctx = requireContext(request)
      const { id } = request.params as { id: string }

      const input = validate(anonymizeCustomerInputSchema, {
        ...(request.body as Record<string, unknown>),
        customerId: id,
      })

      /* 200 e nao 201: nada foi criado. O corpo e o COMPROVANTE, que o lojista
         usa para responder ao titular — o que saiu, o que ficou, e por que. */
      return reply.code(200).send(await anonymizeCustomer(deps, ctx, input))
    },
  )
}
