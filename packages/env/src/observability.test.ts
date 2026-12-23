import { describe, expect, it } from 'vitest'
import { loadApiEnv } from './api.js'
import { sentryEnvironment } from './observability.js'
import { loadWorkerEnv } from './worker.js'

const base = { NODE_ENV: 'production', REDIS_URL: 'redis://localhost:6379' }

describe('envio de erros', () => {
  it('sobe sem nenhuma das variaveis, e vazio conta como ausente', () => {
    for (const vazias of [
      {},
      {
        SENTRY_DSN: '',
        SENTRY_ENVIRONMENT: ' ',
        DEPLOY_TAG: '',
        SENTRY_TRACES_SAMPLE_RATE: '',
        DISCORD_ALERTS_WEBHOOK_URL: '',
        SENTRY_ORG_SLUG: ' ',
      },
    ]) {
      const env = loadWorkerEnv({ ...base, ...vazias })
      expect(env.SENTRY_DSN).toBeUndefined()
      expect(env.DEPLOY_TAG).toBeUndefined()
      expect(env.SENTRY_TRACES_SAMPLE_RATE).toBeUndefined()
      expect(env.DISCORD_ALERTS_WEBHOOK_URL).toBeUndefined()
      expect(env.SENTRY_ORG_SLUG).toBeUndefined()
      expect(sentryEnvironment(env)).toBe('production')
    }
  })

  it('chave que nao serve nao derruba o processo', () => {
    expect(() => loadWorkerEnv({ ...base, SENTRY_DSN: 'qualquer coisa' })).not.toThrow()
    expect(() => loadWorkerEnv({ ...base, DISCORD_ALERTS_WEBHOOK_URL: 'x' })).not.toThrow()
    expect(() => loadWorkerEnv({ ...base, SENTRY_TRACES_SAMPLE_RATE: '10%' })).not.toThrow()
  })

  /* A VM de dev roda com NODE_ENV=production. */
  it('o ambiente do servidor vence o NODE_ENV', () => {
    expect(sentryEnvironment(loadWorkerEnv({ ...base, SENTRY_ENVIRONMENT: 'dev' }))).toBe('dev')
  })

  it('ambiente desconhecido cai no mais restrito, em vez de derrubar', () => {
    const env = loadWorkerEnv({ ...base, NODE_ENV: 'development', SENTRY_ENVIRONMENT: 'prod' })
    expect(sentryEnvironment(env)).toBe('production')
  })
})

describe('eventos de uso — NR-412', () => {
  const api = {
    NODE_ENV: 'production',
    API_URL: 'https://api.exemplo.com',
    DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
    REDIS_URL: 'redis://localhost:6379',
    JWT_SECRET: 'x'.repeat(32),
  }

  it('desligados por padrao, e so `true` liga', () => {
    expect(loadApiEnv(api)).toMatchObject({ USAGE_EVENTS_ENABLED: false })
    for (const value of ['', 'false', '1', 'sim', 'TRUE']) {
      expect(loadApiEnv({ ...api, USAGE_EVENTS_ENABLED: value }).USAGE_EVENTS_ENABLED).toBe(false)
    }
    expect(loadApiEnv({ ...api, USAGE_EVENTS_ENABLED: 'true' }).USAGE_EVENTS_ENABLED).toBe(true)
  })

  it('o worker le as mesmas tres, com o mesmo interruptor — NR-413', () => {
    const worker = { NODE_ENV: 'test', REDIS_URL: 'redis://localhost:6379' }
    expect(loadWorkerEnv(worker)).toMatchObject({ USAGE_EVENTS_ENABLED: false })
    const on = {
      USAGE_EVENTS_ENABLED: 'true',
      POSTHOG_PROJECT_KEY: 'phc_x',
      POSTHOG_HOST: 'http://x',
    }
    expect(loadWorkerEnv({ ...worker, ...on })).toMatchObject({
      ...on,
      USAGE_EVENTS_ENABLED: true,
    })
  })

  it('chave ou destino que nao serve nao derruba a api', () => {
    const env = loadApiEnv({ ...api, POSTHOG_PROJECT_KEY: 'qualquer coisa', POSTHOG_HOST: ' ' })
    expect(env.POSTHOG_PROJECT_KEY).toBe('qualquer coisa')
    expect(env.POSTHOG_HOST).toBeUndefined()
  })

  it('a chave que apaga e opcional, e errada nao derruba a api', () => {
    expect(loadApiEnv({ ...api, POSTHOG_DELETION_KEY: '' }).POSTHOG_DELETION_KEY).toBeUndefined()
    const env = loadApiEnv({ ...api, POSTHOG_DELETION_KEY: 'x', POSTHOG_PROJECT_ID: 'abc' })
    expect([env.POSTHOG_DELETION_KEY, env.POSTHOG_PROJECT_ID]).toEqual(['x', 'abc'])
  })
})
