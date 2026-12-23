import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const CASES_FOLDER = fileURLToPath(new URL('./cases', import.meta.url))
const TEST_STORE = fileURLToPath(new URL('../src/test-support/loja-de-teste.ts', import.meta.url))

/**
 * A versão do conjunto de casos: um resumo dos arquivos que o definem.
 *
 * Calculada, e não escrita à mão, porque número esquecido faria duas rodadas
 * diferentes parecerem comparáveis.
 */
export function suiteVersion(): string {
  const files = readdirSync(CASES_FOLDER)
    .filter((name) => name.endsWith('.ts'))
    .sort()
    .map((name) => join(CASES_FOLDER, name))
  return fingerprint([...files, TEST_STORE].map((file) => readFileSync(file, 'utf8')))
}

export function fingerprint(sources: readonly string[]): string {
  const hash = createHash('sha256')
  for (const source of sources) {
    /* No Windows o git troca o fim de linha, e a versão não pode depender da máquina. */
    hash.update(source.replaceAll('\r\n', '\n')).update('\0')
  }
  return hash.digest('hex').slice(0, 12)
}
