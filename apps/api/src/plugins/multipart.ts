import multipart from '@fastify/multipart'
import type { FastifyInstance } from 'fastify'

/**
 * Upload de arquivo — DEC-030.
 *
 * 5 MB cobre foto de produto e anexo de chamado com folga, sem abrir espaco
 * para alguem encher o disco da VPS com um upload so. Quando um tipo de anexo
 * precisar de mais, o limite sobe aqui — numa linha so, e nao por rota.
 */
const LIMITE_DE_ARQUIVO_EM_BYTES = 5 * 1024 * 1024

export async function registerMultipart(app: FastifyInstance): Promise<void> {
  await app.register(multipart, {
    limits: {
      fileSize: LIMITE_DE_ARQUIVO_EM_BYTES,
      files: 1,
    },
  })
}
