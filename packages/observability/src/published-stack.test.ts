import { describe, expect, it } from 'vitest'
import { isForeignError, parsePublishedStack } from './published-stack.ts'
import { allowedFrames, stackWithoutMessage } from './stack-frames.ts'
import { ANY_PERSONAL, PERSONAL } from './test-support/index.ts'

/** O stack como cada motor o escreve, com os nomes que os builds geram — NR-303. */

const SITE = 'https://exemplo.test'
const CHUNK = '/_next/static/chunks/098-1vptpqs8-.js'

function errorWith(stack: string, message = 'x'): Error {
  return Object.assign(new Error(message), { stack })
}

const framesOf = (stack: string, message?: string) =>
  allowedFrames(parsePublishedStack(stackWithoutMessage(errorWith(stack, message))))

describe('arquivo empacotado', () => {
  it.each([
    ['Chrome', `TypeError: x\n    at save (${SITE}${CHUNK}:1:234)`, `app://${CHUNK}`, 'save'],
    ['Firefox', `save@${SITE}${CHUNK}:1:234\n`, `app://${CHUNK}`, 'save'],
    ['Safari, sem nome', `${SITE}${CHUNK}:1:234\n[native code]`, `app://${CHUNK}`, '<anonymous>'],
    [
      'Hermes',
      'TypeError: x\n    at save (address at index.android.bundle:1:234)',
      'app:///index.android.bundle',
      'save',
    ],
    [
      'app no iPhone',
      'TypeError: x\n    at save (address at /var/mobile/Containers/9F/App.app/main.jsbundle:1:234)',
      'app:///main.jsbundle',
      'save',
    ],
    [
      'servidor do Next',
      'TypeError: x\n    at async save (/app/apps/web/.next/server/chunks/ssr/apps_web_src_[id]_0_o6._.js:1:234)',
      'app:///apps/web/.next/server/chunks/ssr/apps_web_src_[id]_0_o6._.js',
      'async save',
    ],
  ])('%s', (_engine, stack, filename, name) => {
    expect(framesOf(stack)).toEqual([
      { filename, function: name, lineno: 1, colno: 234, in_app: true },
    ])
  })

  /* O evento do navegador e lido de novo no servidor, com o nome ja trocado. */
  it('passar duas vezes pela lista da no mesmo', () => {
    const once = framesOf(`TypeError: x\n    at save (${SITE}${CHUNK}:1:234)`)
    expect(allowedFrames(once)).toEqual(once)
  })

  it('o mais novo fica no fim, e o stack sem fim tem teto', () => {
    const line = (n: number) => `    at f${n} (${SITE}${CHUNK}:1:${n})`
    const stack = ['Error: x', ...Array.from({ length: 200 }, (_, n) => line(n + 1))].join('\n')
    const frames = framesOf(stack)

    expect(frames).toHaveLength(30)
    expect(frames.at(-1)?.function).toBe('f1')
  })

  it.each([
    ['endereco da pagina', `    at f (${SITE}/app/clientes/${PERSONAL.cpfDigits}:1:1)`],
    ['nome so de numero', `    at f (${SITE}/_next/static/chunks/${PERSONAL.cpfDigits}.js:1:1)`],
    ['busca no endereco', `    at f (${SITE}${CHUNK}?q=${PERSONAL.name}:1:1)`],
    ['extensao', `    at f (chrome-extension://maria${CHUNK}:1:1)`],
    ['funcao com dado', `    at ${PERSONAL.email} (${SITE}${CHUNK}:1:1)`],
  ])('%s nao sai', (_name, line) => {
    expect(JSON.stringify(framesOf(`Error: x\n${line}`))).not.toMatch(ANY_PERSONAL)
  })

  it('linha da mensagem que imita um quadro do Safari nao sai', () => {
    const message = `x\nmaria@${SITE}${CHUNK}:1:1`
    expect(framesOf(`Error: ${message}\n    at f (${SITE}${CHUNK}:1:1)`, message)).toHaveLength(1)
    expect(framesOf(`Error: ${message}`, message)).toEqual([])
  })
})

describe('erro que nao e nosso', () => {
  it.each([
    ['extensao do navegador', '    at f (chrome-extension://abc/content.js:1:1)', true],
    ['codigo colado no console', '    at eval (eval at f (:1:1), <anonymous>:1:24)', true],
    ['codigo nosso', `    at f (${SITE}${CHUNK}:1:1)`, false],
    ['sem stack nenhum', '', false],
  ])('%s', (_name, line, isForeign) => {
    expect(isForeignError(errorWith(`Error: x\n${line}`))).toBe(isForeign)
  })
})
