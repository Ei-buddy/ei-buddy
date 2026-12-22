import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * O login guardado no aparelho — NR-281.
 *
 * O armazenamento falso REPETE a regra do `expo-secure-store` de verdade
 * (`isValidKey`, em `SecureStore.ts`): chave com qualquer coisa fora de letra,
 * numero, `.`, `-` e `_` lanca. Um falso que aceitasse tudo deixaria passar o
 * defeito que este arquivo existe para impedir.
 */
const cofre = new Map<string, string>()
const disco = new Map<string, string>()
let semCofre = false

const conferir = (chave: string) => {
  if (semCofre) throw new Error('Armazenamento seguro indisponivel.')
  if (!/^[\w.-]+$/.test(chave)) throw new Error('Invalid key provided to SecureStore.')
}

vi.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 1,
  setItemAsync: async (chave: string, valor: string) => {
    conferir(chave)
    cofre.set(chave, valor)
  },
  getItemAsync: async (chave: string) => {
    conferir(chave)
    return cofre.get(chave) ?? null
  },
  deleteItemAsync: async (chave: string) => {
    conferir(chave)
    cofre.delete(chave)
  },
}))
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: async (k: string) => disco.get(k) ?? null,
    setItem: async (k: string, v: string) => void disco.set(k, v),
    removeItem: async (k: string) => void disco.delete(k),
  },
}))
vi.stubGlobal('__DEV__', false)

const SESSAO = { userId: 'u1', nome: 'Claudia', empresa: 'Loja', empresaId: 'e1', lojas: [] }

/** O app fechado e aberto de novo: o modulo recomeca, o aparelho nao. */
const reabrir = async () => {
  vi.resetModules()
  return import('./session')
}

describe('o login no aparelho', () => {
  beforeEach(() => {
    cofre.clear()
    disco.clear()
    semCofre = false
  })

  it('o token sobrevive a fechar o app', async () => {
    await (await reabrir()).abrirSessao(SESSAO, 'token-1')

    const depois = await reabrir()
    expect(await depois.lerToken()).toBe('token-1')
    expect((await depois.lerSessao())?.nome).toBe('Claudia')
  })

  it('o token so vai para o armazenamento seguro, nunca para o disco comum', async () => {
    await (await reabrir()).abrirSessao(SESSAO, 'token-secreto')
    expect([...cofre.values()]).toEqual(['token-secreto'])
    expect(JSON.stringify([...disco])).not.toContain('token-secreto')
  })

  it('sair apaga o token, tambem depois de reabrir', async () => {
    const s = await reabrir()
    await s.abrirSessao(SESSAO, 'token-1')
    await s.encerrarSessao()
    expect(await s.lerToken()).toBeNull()
    expect(await (await reabrir()).lerToken()).toBeNull()
  })

  it('sem armazenamento seguro, a sessao vale ate o app fechar', async () => {
    semCofre = true
    const s = await reabrir()
    await s.abrirSessao(SESSAO, 'token-1')
    expect(await s.lerToken()).toBe('token-1')
    expect(JSON.stringify([...disco])).not.toContain('token-1')
    expect(await (await reabrir()).lerToken()).toBeNull()
  })

  it('token recusado encerra a sessao e avisa uma vez so', async () => {
    const s = await reabrir()
    await s.abrirSessao(SESSAO, 'token-1')
    const avisos: string[] = []
    s.quandoExpirar(() => avisos.push('login'))

    /* Tres telas perguntaram ao mesmo tempo. */
    await Promise.all(['token-1', 'token-1', 'token-1'].map(s.expirarSessao))
    expect(avisos).toEqual(['login'])
    expect([await s.lerToken(), await s.lerSessao()]).toEqual([null, null])
  })

  it('resposta atrasada do token velho nao derruba o login novo', async () => {
    const s = await reabrir()
    await s.abrirSessao(SESSAO, 'token-novo')
    await s.expirarSessao('token-velho')
    expect(await s.lerToken()).toBe('token-novo')
  })
})
