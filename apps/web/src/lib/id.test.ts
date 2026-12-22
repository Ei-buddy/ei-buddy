import { afterEach, describe, expect, it, vi } from 'vitest'
import { novoId } from './id'

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

describe('novoId — NR-279', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('em https usa o do navegador', () => {
    expect(novoId()).toMatch(UUID_V4)
  })

  it('em http, sem `randomUUID`, ainda da um UUID valido e diferente a cada vez', () => {
    const { getRandomValues } = crypto
    vi.stubGlobal('crypto', { getRandomValues: getRandomValues.bind(crypto) })
    const ids = Array.from({ length: 50 }, novoId)
    for (const id of ids) expect(id).toMatch(UUID_V4)
    expect(new Set(ids).size).toBe(50)
  })
})
