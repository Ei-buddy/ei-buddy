import { describe, expect, it } from 'vitest'
import {
  anonymousUsageEventInputSchema,
  usageEventInputSchema,
  usageEventRecordSchema,
  type UsageEventRecord,
} from './usage-events.js'

/** O que alguem poderia tentar mandar em qualquer campo — RNF-034. */
const PERSONAL = {
  nome: 'Maria de Souza',
  cpf: '529.982.247-25',
  'cpf so com digitos': '52998224725',
  cnpj: '11222333000181',
  telefone: '41999887766',
  'e-mail': 'maria@exemplo.com.br',
  valor: 'R$ 1.234,56',
  ip: '203.0.113.7',
  'url com id': '/app/clientes/3f0c1c52-5d0f-4c1e-9a55-0d6f6f3a1b01',
  'url com busca': '/app/clientes?q=maria',
  conversa: 'vendi dois cafes para a Maria',
}

const COMMIT = '0123456789abcdef0123456789abcdef01234567'

const input = {
  name: 'sale_started',
  platform: 'web',
  screen: '/app/vendas/nova',
  appVersion: COMMIT,
  ageMs: 1_500,
}

const record: UsageEventRecord = {
  name: 'sale_started',
  occurredAt: new Date('2026-12-22T15:00:00Z'),
  platform: 'web',
  screen: '/app/vendas/nova',
  appVersion: '1.4.2',
  companyId: '3f0c1c52-5d0f-4c1e-9a55-0d6f6f3a1b01',
  userId: '3f0c1c52-5d0f-4c1e-9a55-0d6f6f3a1b02',
}

const personalPerField = (fields: readonly string[]): [string, string, string][] =>
  fields.flatMap((field) =>
    Object.entries(PERSONAL).map(([kind, value]): [string, string, string] => [field, kind, value]),
  )

describe('evento que chega da tela', () => {
  it('aceita o do site e o do app', () => {
    expect(usageEventInputSchema.parse(input)).toEqual(input)
    const { appVersion: _, ageMs: __, ...minimum } = input
    expect(
      usageEventInputSchema.parse({ ...minimum, platform: 'mobile', screen: '/pdv' }),
    ).toMatchObject({ platform: 'mobile', screen: '/pdv', ageMs: 0 })
  })

  it.each(personalPerField(['name', 'platform', 'screen', 'appVersion', 'ageMs', 'note']))(
    '%s nao aceita %s',
    (field, _, value) => {
      expect(usageEventInputSchema.safeParse({ ...input, [field]: value }).success).toBe(false)
    },
  )

  it('recusa numero que caberia um telefone na idade', () => {
    expect(usageEventInputSchema.safeParse({ ...input, ageMs: 41999887766 }).success).toBe(false)
    expect(usageEventInputSchema.safeParse({ ...input, ageMs: -1 }).success).toBe(false)
  })

  it('recusa a tela de uma plataforma na outra', () => {
    expect(usageEventInputSchema.safeParse({ ...input, screen: '/pdv' }).success).toBe(false)
  })

  it.each(['companyId', 'userId'])('recusa %s dentro do evento', (field) => {
    expect(usageEventInputSchema.safeParse({ ...input, [field]: record.userId }).success).toBe(
      false,
    )
  })

  it('o que o servidor sabe, e o cadastro iniciado, nao vem por aqui', () => {
    for (const name of ['sale_completed', 'invoice_authorized', 'signup_started']) {
      expect(usageEventInputSchema.safeParse({ ...input, name }).success).toBe(false)
    }
  })

  it('antes do login, so o cadastro iniciado', () => {
    const signup = { platform: 'web', screen: '/criar-conta' }
    expect(
      anonymousUsageEventInputSchema.safeParse({ ...signup, name: 'signup_started' }).success,
    ).toBe(true)
    expect(
      anonymousUsageEventInputSchema.safeParse({ ...signup, name: 'screen_viewed' }).success,
    ).toBe(false)
  })
})

describe('evento pronto para sair', () => {
  it('aceita o completo e o do servidor, sem tela nem pessoa', () => {
    expect(usageEventRecordSchema.parse(record)).toEqual(record)
    const fromServer = {
      name: 'invoice_authorized',
      occurredAt: record.occurredAt,
      platform: 'server',
      companyId: record.companyId,
      userId: null,
    }
    expect(usageEventRecordSchema.parse(fromServer)).toEqual(fromServer)
  })

  it.each(
    personalPerField([
      'name',
      'occurredAt',
      'platform',
      'screen',
      'appVersion',
      'companyId',
      'userId',
      'note',
    ]),
  )('%s nao aceita %s', (field, _, value) => {
    expect(usageEventRecordSchema.safeParse({ ...record, [field]: value }).success).toBe(false)
  })

  it('so o cadastro iniciado sai sem loja, e ele nunca leva identificador', () => {
    const nobody = { companyId: null, userId: null }
    const accepts = (over: object) =>
      usageEventRecordSchema.safeParse({ ...record, ...over }).success

    expect(accepts({ name: 'signup_started', ...nobody })).toBe(true)
    expect(accepts(nobody)).toBe(false)
    expect(accepts({ name: 'signup_started' })).toBe(false)
    expect(accepts({ name: 'signup_started', companyId: null })).toBe(false)
  })
})
