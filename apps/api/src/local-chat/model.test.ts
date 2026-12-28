import type { NewAiTurn } from '@na-regua/core'
import { describe, expect, it } from 'vitest'
import { describeModel, trackSpending } from './model.js'

const spending = trackSpending(() => undefined)
const turn = (costUsdMicros: number | null) => ({ costUsdMicros }) as NewAiTurn

describe('o que a tela diz do modelo', () => {
  it('o dublê nao custa, e quem pediu o real sabe por que nao veio', () => {
    const asked = { used: 'double', modelName: 'openai/gpt-6-luna', spending } as const
    expect(describeModel({ ...asked, requested: 'double' }).notice).toContain('sem custo')
    const fallback = describeModel({ ...asked, requested: 'real' })
    expect(fallback.notice).toContain('falta OPENAI_API_KEY')
    expect(fallback.describeCost).toBeUndefined()
  })

  it('o real avisa que cobra, com a estimativa quando ha preco', () => {
    const real = { requested: 'real', used: 'real', spending } as const
    expect(describeModel({ ...real, modelName: 'openai/gpt-6-luna' }).notice).toBe(
      'Cada mensagem é cobrada na conta da OpenAI: cerca de US$ 0,0045 por mensagem.',
    )
    expect(describeModel({ ...real, modelName: 'openai/outro' }).notice).toContain('não está na')
  })

  it('soma o gasto sem deixar de gravar o turno', async () => {
    const recorded: NewAiTurn[] = []
    let changes = 0
    const tracked = trackSpending(() => (changes += 1))
    const aiTurns = tracked.watch({ record: async (saved) => void recorded.push(saved) })

    await aiTurns.record(turn(4_540))
    await aiTurns.record(turn(5_460))
    expect(tracked.describe()).toBe('Gasto desde que o chat subiu: US$ 0,0100 em 2 resposta(s).')
    await aiTurns.record(turn(null))
    expect(tracked.describe()).toContain('Sem preço conhecido: 1.')
    expect(recorded).toHaveLength(3)
    expect(changes).toBe(3)
  })
})
