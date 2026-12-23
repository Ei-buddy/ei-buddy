import { describe, expect, it } from 'vitest'
import {
  ANNOUNCED_POLICY_CHANGE,
  announcedPolicyChangeSchema,
  policyChangeSeenInputSchema,
  VERSOES_LEGAIS,
} from './legal.js'

/** O anuncio da mudanca da politica — NR-415. */

const valid = {
  version: '2099-01-15',
  summary: 'O prazo dos registros de uso muda.',
  details: ['Os registros de uso passam a ficar por seis meses.'],
}

describe('mudanca anunciada da politica', () => {
  it('o anuncio que esta no codigo pode ir ao ar', () => {
    if (ANNOUNCED_POLICY_CHANGE === null) return
    expect(announcedPolicyChangeSchema.safeParse(ANNOUNCED_POLICY_CHANGE).error).toBeUndefined()
  })

  it('aceita versao futura, com resumo e detalhes', () => {
    expect(announcedPolicyChangeSchema.safeParse(valid).success).toBe(true)
  })

  it.each([
    ['a versao que ja vale: esqueceram de tirar o anuncio', { version: VERSOES_LEGAIS.privacy }],
    ['versao anterior a vigente', { version: '2020-01-01' }],
    ['dia que nao existe', { version: '2099-02-31' }],
    ['sem resumo', { summary: ' ' }],
    ['sem dizer o que muda', { details: [] }],
  ])('recusa %s', (_, wrong) => {
    expect(announcedPolicyChangeSchema.safeParse({ ...valid, ...wrong }).success).toBe(false)
  })
})

describe('o visto', () => {
  it('leva so a versao que apareceu na tela', () => {
    expect(policyChangeSeenInputSchema.safeParse({ version: '2099-01-15' }).success).toBe(true)
    expect(policyChangeSeenInputSchema.safeParse({}).success).toBe(false)
    expect(policyChangeSeenInputSchema.safeParse({ version: 'qualquer' }).success).toBe(false)
    expect(
      policyChangeSeenInputSchema.safeParse({ version: '2099-01-15', userId: 'outra' }).success,
    ).toBe(false)
  })
})
