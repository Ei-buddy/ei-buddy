import { mkdir, readFile, rename, rm, statfs, writeFile } from 'node:fs/promises'
import { dirname, resolve, sep } from 'node:path'
import { AppError, type FileStorage } from '@na-regua/core'

/**
 * Os arquivos da loja no disco do servidor — NR-285, DEC-030.
 *
 * Em producao a pasta vem do host (`ARQUIVOS_DIR` no compose), fora do
 * container: o deploy troca o container, e o que esta dentro dele some. O
 * `infra/backup.sh` copia a mesma pasta para fora da maquina.
 */

/**
 * Espaco que fica livre no disco. O banco mora no mesmo, e Postgres sem espaco
 * para de gravar venda: antes disso, quem para e o envio de foto.
 */
export const RESERVA_DO_DISCO_BYTES = 2 * 1024 ** 3

export function createArquivosEmDisco(
  pasta: string,
  espacoLivre: (pasta: string) => Promise<number> = livreEm,
): FileStorage {
  const raiz = resolve(pasta)

  const caminhoDe = (relativo: string): string => {
    const completo = resolve(raiz, relativo)
    /* O caminho vem do banco e nao do pedido. Ainda assim: uma linha errada la
       nao pode virar leitura de qualquer arquivo do servidor. */
    if (!completo.startsWith(raiz + sep)) throw new Error('Caminho de arquivo fora da pasta.')
    return completo
  }

  return {
    put: async (relativo, bytes) => {
      const destino = caminhoDe(relativo)
      await mkdir(dirname(destino), { recursive: true })
      if ((await espacoLivre(raiz)) - bytes.length < RESERVA_DO_DISCO_BYTES) {
        throw AppError.conflict('Não há espaço para guardar o arquivo agora. Fale com o Suporte.')
      }
      /* `rename` no mesmo disco e atomico: queda no meio deixa um `.parcial`, e
         nao uma foto cortada com o nome certo. */
      await writeFile(`${destino}.parcial`, bytes)
      await rename(`${destino}.parcial`, destino)
    },

    get: async (relativo) => {
      try {
        return await readFile(caminhoDe(relativo))
      } catch (erro) {
        if ((erro as NodeJS.ErrnoException).code === 'ENOENT') return undefined
        throw erro
      }
    },

    remove: async (relativo) => {
      await rm(caminhoDe(relativo), { force: true })
    },
  }
}

async function livreEm(pasta: string): Promise<number> {
  const { bavail, bsize } = await statfs(pasta)
  return bavail * bsize
}
