import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * Toda classe usada na tela existe na folha de estilos importada — NR-311.
 *
 * `styles.blocoAcoes` com o nome errado, ou numa folha que nao o tem, vira
 * `undefined`: nada falha, e a tela so aparece torta. Aconteceu com os botoes
 * de exportar dos Relatorios (a classe estava na folha de OUTRA tela) e com a
 * nota do celular em Empresa (alguem apagou a classe achando que sobrava).
 */
const FONTE = resolve(__dirname, '..')

const telas = (pasta: string): string[] =>
  readdirSync(pasta).flatMap((nome) => {
    const caminho = join(pasta, nome)
    if (statSync(caminho).isDirectory()) return telas(caminho)
    return nome.endsWith('.tsx') ? [caminho] : []
  })

const classesDe = (folha: string): Set<string> => {
  const css = readFileSync(folha, 'utf8').replace(/\/\*[\s\S]*?\*\//gu, '')
  return new Set([...css.matchAll(/\.([A-Za-z_][\w-]*)/gu)].map((m) => m[1] ?? ''))
}

const classesQueFaltam = (tela: string): string[] => {
  const codigo = readFileSync(tela, 'utf8')
  const importes = codigo.matchAll(/^import (\w+) from '([^']+\.module\.css)'$/gmu)
  return [...importes].flatMap(([linha, nome, caminho = '']) => {
    const folha = caminho.startsWith('@/')
      ? join(FONTE, caminho.slice(2))
      : resolve(dirname(tela), caminho)
    const existem = classesDe(folha)
    const usos = codigo
      .replace(linha, '')
      .matchAll(new RegExp(String.raw`(?<![\w./])${nome}\.([A-Za-z_]\w*)`, 'gu'))
    return [...new Set([...usos].map((m) => m[1] ?? ''))]
      .filter((classe) => !existem.has(classe))
      .map((classe) => `${tela.slice(FONTE.length + 1)}: ${nome}.${classe}`)
  })
}

describe('classes das folhas de estilo (NR-311)', () => {
  it('nenhuma tela usa classe que a folha dela nao tem', () => {
    const todas = telas(FONTE)
    expect(todas.length).toBeGreaterThan(100)
    expect(todas.flatMap(classesQueFaltam)).toEqual([])
  })
})
