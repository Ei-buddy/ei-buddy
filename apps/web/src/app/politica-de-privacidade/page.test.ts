import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { VERSOES_LEGAIS } from '@na-regua/contracts'
import { describe, expect, it } from 'vitest'
import { textoDaPagina } from './texto-da-pagina.js'

/**
 * O que a politica PROMETE — NR-302, spec 014 (FR-033, FR-034, FR-036, FR-038).
 *
 * Le o texto que a lojista ve, e nao o arquivo: comentario que cita "90 dias"
 * nao informa ninguem.
 */

const texto = textoDaPagina()
const fonte = readFileSync(fileURLToPath(new URL('./page.tsx', import.meta.url)), 'utf8')
const decisoes = readFileSync(
  fileURLToPath(new URL('../../../../../docs/decisoes/README.md', import.meta.url)),
  'utf8',
)

describe('erros e medicao de uso estao declarados', () => {
  it.each([
    ['o operador de erros', /Sentry/],
    ['o operador de uso', /PostHog/],
    ['a base legal', /Legítimo interesse \(art\. 7, IX\)[^.]*Sentry[^.]*PostHog/],
    ['o tratamento na Uniao Europeia', /na União Europeia, portanto fora do Brasil/],
    ['o prazo dos erros', /erro ficam por até 90 dias/],
    ['o prazo dos cliques', /uso ficam por até 12 meses/],
    ['como pedir para nao ser medida', /chamado em Suporte pedindo para não ser medida/],
    ['o que nunca sai', /nome, CPF, telefone, e-mail, endereço IP, valores, texto de conversa/],
  ])('cita %s', (_, trecho) => {
    expect(texto).toMatch(trecho)
  })
})

describe('o que ja estava prometido continua', () => {
  it('avisa mudanca dentro do sistema antes de valer', () => {
    expect(texto).toContain(
      'Alterações relevantes serão avisadas dentro do sistema antes de passarem a valer.',
    )
  })

  it('nao usa cookie de analise', () => {
    expect(texto).toContain('Não usamos cookie de análise, de publicidade ou de rastreamento.')
  })
})

describe('a versao publicada', () => {
  /* Se a data da pagina e a versao do aceite divergirem, a prova de
     consentimento aponta para um texto que nao e o que a pessoa leu. */
  it('e a mesma que o aceite grava (RF-03)', () => {
    const data = /atualizadoEm="(\d{4}-\d{2}-\d{2})"/.exec(fonte)?.[1]

    expect(data).toBe(VERSOES_LEGAIS.privacy)
  })

  it('tem a falta de revisao juridica registrada na DEC-016, com a data', () => {
    const [ano, mes, dia] = VERSOES_LEGAIS.privacy.split('-')
    const dec016 = decisoes.split('### DEC-016')[1]?.split('\n### ')[0] ?? ''

    expect(dec016).toContain(`${dia}/${mes}/${ano}`)
    expect(dec016).toMatch(/antes da revisão jurídica/)
  })
})
