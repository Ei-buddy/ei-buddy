import { randomUUID } from 'node:crypto'
import { createReadStream, existsSync, mkdirSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import type { Readable } from 'node:stream'
import { join } from 'node:path'
import type { CompanyId, FileStore } from '@na-regua/core'

/**
 * Armazenamento de arquivos em disco local — DEC-030.
 *
 * ## Por que disco, e para sempre
 *
 * "AKA" e o nome do VPS de producao — o mesmo servidor que ja roda os
 * conteineres do EiBuddy, e nao um servico de terceiro. Nesse cenario, bind
 * mount bate FTP ou S3: sem protocolo de rede, sem adapter proprio, o espaco
 * so precisa estar no plano de hospedagem — e ja esta. Unico adapter, como o
 * `ExportSink` fez para a exportacao: se um dia a decisao mudar, trocar a
 * composicao e o custo inteiro da migracao.
 *
 * ## A chave nunca ve o nome do usuario
 *
 * `save` gera `<companyId>/<uuid><extensao>`. A extensao vem de uma
 * allow-list por content-type — nunca do nome original do arquivo. Nenhuma
 * string vinda do usuario chega a `path.join`: path traversal fica
 * impossivel por construcao, e nao por uma checagem que alguem podia
 * esquecer de escrever.
 */

const EXTENSAO_POR_TIPO: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'application/pdf': '.pdf',
}

/** Tipo fora da allow-list ainda assim grava — so sem extensao no nome. */
function extensaoDe(contentType: string): string {
  return EXTENSAO_POR_TIPO[contentType] ?? ''
}

/** Fora de `src`, e ignorado pelo git — como o `.dev` da exportacao. */
export const BASE_PADRAO = join(process.cwd(), '.dev', 'armazenamento')

export class ArmazenamentoEmDisco implements FileStore {
  constructor(private readonly base: string = BASE_PADRAO) {}

  async save(
    companyId: CompanyId,
    bytes: Buffer,
    meta: { readonly contentType: string },
  ): Promise<{ readonly key: string; readonly byteSize: number }> {
    const key = `${randomUUID()}${extensaoDe(meta.contentType)}`
    const pasta = join(this.base, companyId)
    mkdirSync(pasta, { recursive: true })
    await writeFile(join(pasta, key), bytes)
    return { key, byteSize: bytes.byteLength }
  }

  async read(companyId: CompanyId, key: string): Promise<Readable | undefined> {
    /*
     * `key` e sempre o que `save` devolveu — um uuid, sem `/` nem `..`. Ainda
     * assim o caminho final e conferido contra a pasta da empresa antes de
     * abrir: se algum dia `key` vier de outro lugar (um bug de autorizacao a
     * montante), isto barra a fuga do diretorio em vez de abrir o que
     * `path.join` resolver.
     */
    const pasta = join(this.base, companyId)
    const caminho = join(pasta, key)
    if (!caminho.startsWith(pasta + '/') || !existsSync(caminho)) return undefined

    return createReadStream(caminho)
  }
}
