import {
  type FileContentType,
  type FileOutput,
  type FilePurpose,
  REGRAS_DO_ARQUIVO,
} from '@na-regua/contracts'
import { AppError } from '../app-error.js'
import { assertCanWrite, assertPapelPodeEscrever } from '../authorization.js'
import type { ExecutionContext } from '../context.js'
import type { FileRepository, FileStorage } from '../ports/files.js'
import { tipoDoArquivo } from './tipo-do-arquivo.js'

export type FileDeps = {
  readonly files: FileRepository
  readonly storage: FileStorage
  readonly newId: () => string
}

export type FileContent = Pick<FileOutput, 'fileName' | 'contentType'> & {
  readonly bytes: Uint8Array
}

/**
 * Quanto cada loja pode guardar.
 *
 * Cabem mais de cinco mil fotos do tamanho que as telas enviam. O teto existe
 * porque o disco e o mesmo do banco: uma loja enviando sem parar encheria o
 * servidor de todas.
 */
export const LIMITE_POR_LOJA_BYTES = 500 * 1024 * 1024

/** Depois disto, arquivo que nada cita e sobra. Ver `removeUnused`. */
const PRAZO_DO_ARQUIVO_SOLTO_MS = 24 * 60 * 60 * 1000

const EXTENSAO: Readonly<Record<FileContentType, string>> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'application/pdf': 'pdf',
}

const RECUSA_DO_TIPO: Readonly<Record<FilePurpose, string>> = {
  product: 'A foto precisa ser JPG, PNG ou WebP.',
  ticket: 'O anexo precisa ser uma imagem (JPG, PNG ou WebP) ou um PDF.',
}

/** Guarda um arquivo e devolve o id com que o produto ou a mensagem o citam. */
export async function uploadFile(
  deps: FileDeps,
  ctx: ExecutionContext,
  input: { readonly purpose: FilePurpose; readonly fileName: string; readonly bytes: Uint8Array },
): Promise<FileOutput> {
  /* Loja com a assinatura suspensa continua abrindo chamado (RF-117), e o print
     do problema vai junto. */
  if (input.purpose === 'ticket') assertPapelPodeEscrever(ctx)
  else assertCanWrite(ctx)

  const { tipos, maximoBytes } = REGRAS_DO_ARQUIVO[input.purpose]
  const contentType = tipoDoArquivo(input.bytes)
  if (contentType === undefined || !tipos.includes(contentType)) {
    throw AppError.validation(RECUSA_DO_TIPO[input.purpose])
  }
  if (input.bytes.length > maximoBytes) {
    throw AppError.validation(
      `O arquivo passa de ${maximoBytes / (1024 * 1024)} MB. Envie um menor.`,
    )
  }

  /* Antes de contar o espaco: a foto que acabou de ser trocada ainda ocupa. */
  await limparSoltos(deps, ctx)
  if ((await deps.files.usedBytes(ctx.companyId)) + input.bytes.length > LIMITE_POR_LOJA_BYTES) {
    throw AppError.conflict('A loja chegou ao limite de espaço para arquivos. Fale com o Suporte.')
  }

  const id = deps.newId()
  /* A pasta e da empresa para dar para copiar ou apagar tudo de uma loja. O
     nome que a pessoa deu ao arquivo nao entra no caminho. */
  const storagePath = `${ctx.companyId}/${id}.${EXTENSAO[contentType]}`

  await deps.storage.put(storagePath, input.bytes)
  try {
    return await deps.files.create({
      id,
      companyId: ctx.companyId,
      purpose: input.purpose,
      fileName: input.fileName,
      contentType,
      byteSize: input.bytes.length,
      storagePath,
      createdBy: ctx.userId,
      createdAt: ctx.now,
    })
  } catch (erro) {
    /* Sem o registro, ninguem acharia o arquivo para apagar depois. */
    await deps.storage.remove(storagePath)
    throw erro
  }
}

/** O conteudo de um arquivo da propria loja. */
export async function openFile(
  deps: Pick<FileDeps, 'files' | 'storage'>,
  ctx: ExecutionContext,
  fileId: string,
): Promise<FileContent> {
  const arquivo = await deps.files.find(ctx.companyId, fileId)
  const bytes = arquivo && (await deps.storage.get(arquivo.storagePath))
  if (arquivo === undefined || bytes === undefined) {
    throw AppError.notFound('Arquivo não encontrado.')
  }
  return { fileName: arquivo.fileName, contentType: arquivo.contentType, bytes }
}

async function limparSoltos(deps: FileDeps, ctx: ExecutionContext): Promise<void> {
  const antes = new Date(ctx.now.getTime() - PRAZO_DO_ARQUIVO_SOLTO_MS)
  for (const caminho of await deps.files.removeUnused(ctx.companyId, antes)) {
    await deps.storage.remove(caminho)
  }
}
