import { MAIOR_ARQUIVO_BYTES, TIPOS_DE_ARQUIVO, uploadFileQuerySchema } from '@na-regua/contracts'
import { AppError, type FileContent, type FileDeps, openFile, uploadFile } from '@na-regua/core'
import type { FastifyInstance, FastifyReply } from 'fastify'
import { requireContext } from '../plugins/execution-context.js'
import { LIMITE_DE_ESCRITA } from '../plugins/rate-limit.js'
import { validate } from '../plugins/validate.js'

export type ArquivosDeps = FileDeps

/**
 * Foto do produto e anexo do chamado — NR-285.
 *
 * O corpo e o arquivo puro, e nao JSON com base64: base64 cresce um terco e
 * obriga a ter o arquivo duas vezes na memoria.
 */
export function registerArquivosRoutes(app: FastifyInstance, deps: ArquivosDeps): void {
  /* Escopo proprio: fora dele, uma rota de JSON que receba uma imagem continua
     recusando pelo tipo, em vez de passar a aceitar um corpo binario. */
  void app.register(async (escopo) => {
    escopo.addContentTypeParser(
      [...TIPOS_DE_ARQUIVO],
      { parseAs: 'buffer', bodyLimit: MAIOR_ARQUIVO_BYTES },
      (_request, corpo, pronto) => pronto(null, corpo),
    )
    escopo.setErrorHandler((erro, _request, _reply) => {
      const codigo = (erro as { code?: unknown }).code
      if (codigo === 'FST_ERR_CTP_BODY_TOO_LARGE') {
        throw AppError.validation(
          `O arquivo passa de ${MAIOR_ARQUIVO_BYTES / (1024 * 1024)} MB. Envie um menor.`,
        )
      }
      if (codigo === 'FST_ERR_CTP_INVALID_MEDIA_TYPE') {
        throw AppError.validation('Envie uma imagem (JPG, PNG ou WebP) ou um PDF.')
      }
      throw erro
    })

    escopo.post(
      '/arquivos',
      { config: { rateLimit: LIMITE_DE_ESCRITA }, bodyLimit: MAIOR_ARQUIVO_BYTES },
      async (request, reply) => {
        const ctx = requireContext(request)
        const { purpose, fileName } = validate(uploadFileQuerySchema, request.query)
        if (!Buffer.isBuffer(request.body) || request.body.length === 0) {
          throw AppError.validation('O arquivo chegou vazio. Escolha de novo.')
        }
        const bytes = request.body
        return reply.code(201).send(await uploadFile(deps, ctx, { purpose, fileName, bytes }))
      },
    )
  })

  app.get('/arquivos/:id', async (request, reply) => {
    const ctx = requireContext(request)
    const { id } = request.params as { id: string }
    return enviarConteudo(reply, await openFile(deps, ctx, id))
  })
}

/**
 * Devolve um arquivo que alguem enviou, sem deixar o navegador interpreta-lo.
 *
 * `nosniff` e `sandbox` porque ele sai do nosso endereco: um conteudo que o
 * navegador resolvesse tratar como pagina rodaria com a sessao de quem abriu. O
 * PDF vai como download pelo mesmo motivo.
 *
 * O id nunca passa a ser outro arquivo (trocar a foto cria um id novo), entao a
 * copia do navegador nao envelhece. `private` porque so a loja pode ver.
 */
export function enviarConteudo(reply: FastifyReply, arquivo: FileContent): FastifyReply {
  const disposicao = arquivo.contentType === 'application/pdf' ? 'attachment' : 'inline'
  return reply
    .header('content-type', arquivo.contentType)
    .header(
      'content-disposition',
      `${disposicao}; filename*=UTF-8''${encodeURIComponent(arquivo.fileName)}`,
    )
    .header('cache-control', 'private, max-age=31536000, immutable')
    .header('x-content-type-options', 'nosniff')
    .header('content-security-policy', "default-src 'none'; sandbox")
    .send(Buffer.from(arquivo.bytes))
}
