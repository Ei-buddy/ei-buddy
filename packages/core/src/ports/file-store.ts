import type { Readable } from 'node:stream'
import type { CompanyId } from '../context.js'

/**
 * Armazenamento de arquivos — DEC-030, NR-015.
 *
 * Uma porta so, um adapter so (disco local, montado na mesma VPS que ja roda
 * os conteineres — "AKA" e o nome do servidor, nao um protocolo). Se um dia a
 * decisao mudar, trocar o adapter na composicao e o custo inteiro da
 * migracao — mesma aposta que `ExportSink` fez para o destino da exportacao.
 */

export type FileStore = {
  /**
   * Grava os bytes e devolve uma CHAVE OPACA, gerada pelo adapter.
   *
   * Nunca o nome de arquivo do usuario: e assim que path traversal fica
   * impossivel por construcao, e nao por uma checagem que alguem podia
   * esquecer de escrever. `companyId` entra na chave para dois arquivos de
   * empresas diferentes nunca disputarem o mesmo caminho.
   */
  save(
    companyId: CompanyId,
    bytes: Buffer,
    meta: { readonly contentType: string },
  ): Promise<{ readonly key: string; readonly byteSize: number }>

  /**
   * Le de volta pela chave. So o stream: o content-type para responder a
   * requisicao vem da linha de `attachments` (quem gravou ja sabia), nao
   * daqui — o adapter nao deveria precisar adivinhar pela extensao.
   *
   * `companyId` entra nos dois lados de proposito: mesmo que alguem descubra
   * a chave de outra empresa, ler fora do prefixo dela devolve `undefined` —
   * defesa em profundidade, nao so autorizacao na tabela de `attachments`.
   */
  read(companyId: CompanyId, key: string): Promise<Readable | undefined>
}
