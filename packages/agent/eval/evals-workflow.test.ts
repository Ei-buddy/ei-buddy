import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * O botão dos evals no GitHub — NR-431, FR-020 e FR-032.
 *
 * O que estas regras guardam só apareceria depois de gasto o dinheiro, ou de
 * vazada a chave.
 */

const FOLDER = fileURLToPath(new URL('../../../.github/workflows', import.meta.url))
const BUTTON = 'evals-buddy.yml'
const SECRET = 'EVALS_OPENAI_API_KEY'

const read = (name: string) => readFileSync(join(FOLDER, name), 'utf8').replaceAll('\r\n', '\n')

/** Sem os comentários: o que o GitHub executa. */
const code = (name: string) => read(name).replace(/^\s*#.*$/gm, '')

/** O bloco de uma chave: as linhas mais recuadas que ela, até a próxima no mesmo nível. */
function block(text: string, key: string, indent = 0): string {
  const margin = ' '.repeat(indent)
  const [, after = ''] = text.split(new RegExp(`^${margin}${key}:.*$`, 'm'))
  const [own = ''] = after.split(new RegExp(`^ {0,${indent}}\\S`, 'm'))
  return own
}

const keys = (text: string, indent: number) =>
  [...text.matchAll(new RegExp(`^ {${indent}}([\\w-]+):`, 'gm'))].map((m) => m[1])

const others = readdirSync(FOLDER).filter((name) => name !== BUTTON)

describe('o botão dos evals', () => {
  const workflow = code(BUTTON)

  it('só dispara à mão, o que no GitHub exige permissão de escrita', () => {
    expect(keys(block(workflow, 'on'), 2)).toEqual(['workflow_dispatch'])
  })

  it('a chave vai só para a rodada, no ambiente protegido e quando se pede para gastar', () => {
    const jobs = block(workflow, 'jobs')
    expect(keys(jobs, 2)).toEqual(['estimativa', 'rodada'])
    const run = block(jobs, 'rodada', 2)
    expect(run).toMatch(/^ {4}environment: evals$/m)
    expect(run).toMatch(/^ {4}if: inputs\.gastar$/m)
    expect(block(workflow, 'on')).toMatch(/gastar:[^]*?default: false/)
    expect(run).toContain(`OPENAI_API_KEY: \${{ secrets.${SECRET} }}`)
    expect(workflow.match(/secrets\./g)).toHaveLength(1)
    expect(block(jobs, 'estimativa', 2)).not.toContain('--run')
  })

  it('o token do GitHub não escreve nada', () => {
    expect(workflow).not.toMatch(/: write\b/)
    expect(block(workflow, 'permissions').trim()).toBe('contents: read')
  })

  it('o que se digita no botão não vira comando', () => {
    const scripts = workflow.split(/^ +run: /m).slice(1)
    for (const script of scripts) {
      expect(script.split(/^ {6}- /m)[0]).not.toContain('${{')
    }
  })

  it('nenhum outro workflow alcança a chave nem gasta com eval', () => {
    for (const name of others) {
      expect(code(name), name).not.toContain(SECRET)
      expect(code(name), name).not.toMatch(/eval\b.*--run|eval\/main\.ts/)
    }
  })
})
