import type { AnnouncedPolicyChange } from '@na-regua/contracts'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import PoliticaDePrivacidade from './page.js'

/** A pagina publica com e sem mudanca anunciada — NR-415. */

const announced = vi.hoisted(() => ({ change: null as AnnouncedPolicyChange | null }))
vi.mock('@na-regua/contracts/announced-policy-change', () => ({
  get ANNOUNCED_POLICY_CHANGE() {
    return announced.change
  },
}))

function pageWith(change: AnnouncedPolicyChange | null) {
  announced.change = change
  const html = renderToStaticMarkup(PoliticaDePrivacidade())
  return { html, text: html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ') }
}

describe('mudanca anunciada na pagina da politica', () => {
  it('mostra a data, o que muda e que o texto de hoje ainda vale', () => {
    const { html, text } = pageWith({
      version: '2099-01-15',
      summary: 'O prazo dos registros de uso muda.',
      details: ['Ficam por seis meses.', 'Antes ficavam por doze.'],
    })

    expect(html).toContain('id="mudanca-anunciada"')
    expect(text).toContain(
      'O que muda em 15/01/2099 O prazo dos registros de uso muda. ' +
        'Ficam por seis meses. Antes ficavam por doze. Até lá, continua valendo o texto abaixo.',
    )
    /* A versao vigente continua inteira, com a data dela. */
    expect(text).toContain('Atualizado em 22/12/2026')
    expect(text).toContain('Quem mais tem acesso')
  })

  it('sem anuncio, a pagina e so o texto vigente', () => {
    const { html, text } = pageWith(null)

    expect(html).not.toContain('mudanca-anunciada')
    expect(text).not.toContain('O que muda em')
  })
})
