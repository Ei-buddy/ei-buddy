import { describe, expect, it } from 'vitest'
import { InterruptedTurnError } from '../src/turn-usage.js'
import { providerFailureOf } from './provider-failure.js'

const USAGE = {
  model: 'openai/gpt-6-luna',
  steps: 0,
  inputTokens: 0,
  cachedInputTokens: 0,
  outputTokens: 0,
  isComplete: true,
}

/** Como chega do Buddy: o erro do AI SDK dentro de `InterruptedTurnError`. */
function interruptedBy(cause: object): InterruptedTurnError {
  return new InterruptedTurnError(USAGE, cause)
}

function apiCallError(extra: object): Error {
  return Object.assign(new Error('corpo do provedor'), { name: 'AI_APICallError' }, extra)
}

describe('falha do provedor', () => {
  it.each([
    [401, 'key-rejected'],
    [403, 'key-rejected'],
    [404, 'model-unavailable'],
    [408, 'timeout'],
    [429, 'rate-limited'],
    [500, 'unavailable'],
    [503, 'unavailable'],
    [504, 'timeout'],
    [200, 'unavailable'],
  ])('HTTP %i vira %s', (statusCode, code) => {
    expect(providerFailureOf(interruptedBy(apiCallError({ statusCode })))).toEqual({
      code,
      httpStatus: statusCode,
    })
  })

  it.each([
    ['conexão recusada', apiCallError({ cause: { code: 'ECONNREFUSED' } }), 'unreachable'],
    ['conexão caída no meio', { code: 'ECONNRESET' }, 'unreachable'],
    [
      'tempo do cliente HTTP',
      apiCallError({ cause: { code: 'UND_ERR_HEADERS_TIMEOUT' } }),
      'timeout',
    ],
    ['chamada abortada', new DOMException('x', 'TimeoutError'), 'timeout'],
  ])('%s vira %s', (_nome, cause, code) => {
    expect(providerFailureOf(interruptedBy(cause))).toEqual({ code })
  })
})

describe('falha do Buddy', () => {
  it.each([
    ['pedido malformado (HTTP 400)', apiCallError({ statusCode: 400 })],
    ['defeito no código', new TypeError('x is not a function')],
  ])('%s não é do provedor', (_nome, cause) => {
    expect(providerFailureOf(interruptedBy(cause))).toBeUndefined()
  })
})
