import { describe, expect, it } from 'vitest'
import { isCompanyDataComplete } from './company-data.js'

const completa = {
  legalName: 'Mercearia Teste LTDA',
  cnpj: '11222333000181',
  email: 'contato@loja.local',
  phone: '41999990000',
  address: {
    zipCode: '80010000',
    street: 'Rua XV',
    number: '100',
    complement: null,
    district: 'Centro',
    city: 'Curitiba',
    state: 'PR',
  },
}

describe('isCompanyDataComplete', () => {
  it('completa sem complemento e sem os dados fiscais', () => {
    expect(isCompanyDataComplete(completa)).toBe(true)
  })

  it.each(['zipCode', 'street', 'number', 'district', 'city', 'state'] as const)(
    'sem %s ainda falta dado',
    (campo) => {
      const sem = (valor: string | null) =>
        isCompanyDataComplete({ ...completa, address: { ...completa.address, [campo]: valor } })
      expect(sem(null)).toBe(false)
      expect(sem('  ')).toBe(false)
    },
  )
})
