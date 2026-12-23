import { describe, expect, it } from 'vitest'
import { POSTHOG_EU_HOST, posthogOffReason, type PostHogDestination } from './posthog-gate.js'

const ready: PostHogDestination = {
  isEnabled: true,
  projectKey: 'phc_chave0de0mentira0para0teste',
  host: undefined,
  environment: 'production',
}

const reason = (over: Partial<PostHogDestination>, declared?: readonly string[]) =>
  posthogOffReason({ ...ready, ...over }, declared)

describe('quando os eventos de uso podem sair', () => {
  it('ligados, com a chave de envio, e a politica citando o PostHog', () => {
    expect(reason({}, ['PostHog'])).toBeUndefined()
    expect(reason({ host: POSTHOG_EU_HOST }, ['PostHog'])).toBeUndefined()
  })

  it('desligados por padrao, mesmo com a chave configurada', () => {
    expect(reason({ isEnabled: false })).toMatch(/USAGE_EVENTS_ENABLED/)
    expect(reason({ projectKey: undefined })).toMatch(/ausente/)
  })

  it('em producao, so com a politica que cita o PostHog no ar', () => {
    expect(reason({}, ['Sentry'])).toMatch(/politica de privacidade/)
    expect(reason({ environment: 'development' }, ['Sentry'])).toBeUndefined()
  })

  it.each(['phx_chave0que0le0e0apaga0dados', 'phc_curta', 'qualquer coisa'])(
    'recusa %s, sem repetir a chave no motivo',
    (projectKey) => {
      const text = reason({ projectKey })
      expect(text).toMatch(/formato/)
      expect(text).not.toContain(projectKey)
    },
  )

  it.each([
    'https://us.i.posthog.com',
    'http://eu.i.posthog.com',
    'https://eu.i.posthog.com.exemplo.com',
    'https://127.0.0.1.exemplo.com',
    'nao e url',
  ])('recusa o destino %s em qualquer ambiente', (host) => {
    expect(reason({ host })).toMatch(/Uniao Europeia/)
    expect(reason({ host, environment: 'development' })).toMatch(/Uniao Europeia/)
  })

  it('o destino falso na propria maquina vale fora de producao, e so fora', () => {
    const host = 'http://127.0.0.1:8123'
    expect(reason({ host, environment: 'test' })).toBeUndefined()
    expect(reason({ host })).toMatch(/Uniao Europeia/)
  })
})
