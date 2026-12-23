import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { OPERADORES_DECLARADOS } from '@na-regua/contracts'
import { describe, expect, it } from 'vitest'

/**
 * O que a politica diz e o que o servidor faz, presos um ao outro — NR-401,
 * spec 014 FR-035.
 *
 * A api e o worker so ligam o envio de erros em producao se o Sentry estiver em
 * `OPERADORES_DECLARADOS`. A lista sozinha seria uma promessa: alguem a
 * preencheria para ligar o envio, e a pagina continuaria sem dizer nada.
 */

const PAGINA = fileURLToPath(new URL('../app/politica-de-privacidade/page.tsx', import.meta.url))
/** Quem so entra na politica junto do codigo que envia o dado. */
const COM_PORTAO = ['Sentry', 'PostHog']

/* Comentario do arquivo nao e texto que o titular le. */
const texto = readFileSync(PAGINA, 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/^\s*\/\/.*$/gm, '')

describe('operadores declarados', () => {
  it.each(COM_PORTAO)('%s esta na lista se, e so se, a politica o cita', (nome) => {
    expect(OPERADORES_DECLARADOS.includes(nome)).toBe(texto.includes(nome))
  })

  it('tudo o que a lista declara esta escrito na pagina', () => {
    expect(OPERADORES_DECLARADOS.filter((nome) => !texto.includes(nome))).toEqual([])
  })
})
