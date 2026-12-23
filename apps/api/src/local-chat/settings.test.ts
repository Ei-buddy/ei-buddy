import { describe, expect, it } from 'vitest'
import {
  checkEnvironment,
  DEFAULT_PORT,
  environmentFor,
  newCredentials,
  readOptions,
  resolveModel,
} from './settings.js'

const LOCAL = {
  NODE_ENV: 'development',
  DATABASE_URL: 'postgresql://app:segredo@localhost:5432/banco',
  REDIS_URL: 'redis://127.0.0.1:6379',
}

describe('parametros do chat local', () => {
  it('sem parametro, o modelo e o dublê: o que custa precisa ser pedido', () => {
    expect(readOptions([])).toEqual({ model: 'double', port: DEFAULT_PORT })
    expect(readOptions(['--', '--modelo=real', '--porta', '4555'])).toEqual({
      model: 'real',
      port: 4555,
    })
  })

  it.each([['--modelo=caro'], ['--porta=abc'], ['--porta=80'], ['--outro'], ['real']])(
    'recusa %s com instrucao',
    (argument) => {
      expect(() => readOptions([argument])).toThrow(/^(Use|A porta|Não entendi)/)
    },
  )
})

describe('ambiente do chat local', () => {
  it('aceita a maquina de quem desenvolve', () => {
    expect(() => checkEnvironment(LOCAL)).not.toThrow()
  })

  it('recusa producao e servidor, mesmo com banco local', () => {
    expect(() => checkEnvironment({ ...LOCAL, NODE_ENV: 'production' })).toThrow(/produção/)
    expect(() => checkEnvironment({ ...LOCAL, DEPLOY_TAG: 'abc123' })).toThrow(/servidor/)
  })

  it.each([
    'postgresql://app:segredo@db.exemplo.com:5432/banco',
    'postgresql://app:segredo@localhost.exemplo.com/banco',
    'postgresql://localhost:segredo@10.0.0.1/banco',
    'postgresql://app:segredo@localhost,db.exemplo.com/banco',
    'postgresql://app:segredo@localhost/banco?host=db.exemplo.com',
    'isto nao e um endereco',
  ])('recusa banco de fora, sem repetir o endereco: %s', (url) => {
    const check = () => checkEnvironment({ ...LOCAL, DATABASE_URL: url })
    expect(check).toThrow(/DATABASE_URL precisa apontar para localhost/)
    expect(check).not.toThrow(/segredo|exemplo/)
  })

  it('sem .env, diz o comando que resolve', () => {
    expect(() => checkEnvironment({})).toThrow(/pnpm setup/)
  })

  it('modelo real sem chave cai no dublê', () => {
    expect(resolveModel('real', {})).toBe('double')
    expect(resolveModel('real', { OPENAI_API_KEY: ' ' })).toBe('double')
    expect(resolveModel('real', { OPENAI_API_KEY: 'chave' })).toBe('real')
    expect(resolveModel('double', { OPENAI_API_KEY: 'chave' })).toBe('double')
  })

  it('no dublê a chave sai do processo; no real ela fica como estava', () => {
    const credentials = newCredentials()
    expect(environmentFor('double', 'http://127.0.0.1:1', credentials)).toMatchObject({
      OPENAI_API_KEY: '',
    })
    expect(environmentFor('real', 'http://127.0.0.1:1', credentials)).not.toHaveProperty(
      'OPENAI_API_KEY',
    )
  })
})
