import { randomBytes } from 'node:crypto'
import { criarGatilhosFocusFalso } from '@na-regua/fiscal'
import { describe, expect, it } from 'vitest'
import {
  caminhoDoGatilho,
  confereSegredo,
  garantirGatilhoNfsen,
  type GatilhoNfsenDeps,
  segredoDoGatilho,
  vendaDaReferencia,
} from './gatilho-da-nfse.js'

const CHAVE = randomBytes(32)
const EMPRESA = '11111111-1111-4111-8111-111111111111'
const OUTRA = '22222222-2222-4222-8222-222222222222'
const VENDA = '3f2b8c1a-9d4e-4f6a-8b7c-0123456789ab'

describe('segredo do gatilho — NR-245', () => {
  it('e o mesmo para a mesma empresa e chave, e outro para outra empresa', () => {
    expect(segredoDoGatilho(CHAVE, EMPRESA)).toBe(segredoDoGatilho(CHAVE, EMPRESA))
    expect(segredoDoGatilho(CHAVE, EMPRESA)).not.toBe(segredoDoGatilho(CHAVE, OUTRA))
    expect(segredoDoGatilho(randomBytes(32), EMPRESA)).not.toBe(segredoDoGatilho(CHAVE, EMPRESA))
  })

  it('nao revela a chave nem o id: e um HMAC em base64url', () => {
    const s = segredoDoGatilho(CHAVE, EMPRESA)
    expect(s).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(s).not.toContain(EMPRESA)
  })

  it('confere so o segredo certo da empresa certa', () => {
    const s = segredoDoGatilho(CHAVE, EMPRESA)
    expect(confereSegredo(CHAVE, EMPRESA, s)).toBe(true)
    expect(confereSegredo(CHAVE, OUTRA, s)).toBe(false)
    expect(confereSegredo(CHAVE, EMPRESA, `${s}x`)).toBe(false)
    expect(confereSegredo(CHAVE, EMPRESA, '')).toBe(false)
    expect(confereSegredo(CHAVE, EMPRESA, undefined)).toBe(false)
    expect(confereSegredo(CHAVE, EMPRESA, ['a'])).toBe(false)
  })
})

describe('referencia da Focus de volta para a venda — NR-245', () => {
  it('desfaz `referenciaDaNfsen`: UUID sem hifens + nfse', () => {
    expect(vendaDaReferencia(`${VENDA.replace(/-/g, '')}nfse`)).toBe(VENDA)
    expect(vendaDaReferencia(`${VENDA.replace(/-/g, '').toUpperCase()}nfse`)).toBe(VENDA)
  })

  it('o que nao e NFS-e nossa fica indefinido', () => {
    expect(vendaDaReferencia(VENDA.replace(/-/g, ''))).toBeUndefined()
    expect(vendaDaReferencia(`${VENDA.replace(/-/g, '')}nfce`)).toBeUndefined()
    expect(vendaDaReferencia('abcnfse')).toBeUndefined()
    expect(vendaDaReferencia(42)).toBeUndefined()
    expect(vendaDaReferencia(undefined)).toBeUndefined()
  })
})

describe('garantir o gatilho da empresa — NR-245', () => {
  function montar(inicial: { gatilho?: string | null; token?: string | undefined } = {}) {
    let gatilho = inicial.gatilho ?? null
    const gatilhos = criarGatilhosFocusFalso()
    const deps: GatilhoNfsenDeps = {
      credenciais: {
        tokenDe: async () => ('token' in inicial ? inicial.token : 'tok-empresa'),
        gatilhoNfsen: async () => gatilho,
        registrarGatilhoNfsen: async (_id, novo) => {
          gatilho = novo
        },
      },
      gatilhos,
      baseUrl: 'https://api.exemplo.com.br',
      chave: CHAVE,
    }
    return { deps, gatilhos, gatilho: () => gatilho }
  }
  const EMITE = { companyId: EMPRESA, cnpj: '12345678000195', emiteNfse: true }

  it('cria com a URL da empresa e o segredo dela, e guarda o id', async () => {
    const m = montar()
    expect(await garantirGatilhoNfsen(m.deps, EMITE)).toBe('criado')
    expect(m.gatilhos.criados).toEqual([
      {
        cnpj: '12345678000195',
        url: `https://api.exemplo.com.br${caminhoDoGatilho(EMPRESA)}`,
        autorizacao: segredoDoGatilho(CHAVE, EMPRESA),
      },
    ])
    expect(m.gatilho()).toBe('gatilho-1')
  })

  it('e idempotente: com id guardado, nao cria outro', async () => {
    const m = montar()
    await garantirGatilhoNfsen(m.deps, EMITE)
    expect(await garantirGatilhoNfsen(m.deps, EMITE)).toBe('ja-existia')
    expect(m.gatilhos.criados).toHaveLength(1)
  })

  it('loja que nao emite NFS-e nao ganha gatilho', async () => {
    const m = montar()
    expect(await garantirGatilhoNfsen(m.deps, { ...EMITE, emiteNfse: false })).toBe('nao-emite')
    expect(m.gatilhos.criados).toHaveLength(0)
  })

  it('sem token de emissao, nao ha com que cadastrar', async () => {
    const m = montar({ token: undefined })
    expect(await garantirGatilhoNfsen(m.deps, EMITE)).toBe('sem-token')
    expect(m.gatilhos.criados).toHaveLength(0)
  })

  it('recusa da Focus sobe e nao guarda id nenhum', async () => {
    const m = montar()
    const deps: GatilhoNfsenDeps = {
      ...m.deps,
      gatilhos: {
        criarNfsen: async () => {
          throw new Error('recusou')
        },
      },
    }
    await expect(garantirGatilhoNfsen(deps, EMITE)).rejects.toThrow('recusou')
    expect(m.gatilho()).toBeNull()
  })
})
