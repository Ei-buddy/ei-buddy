import { confirmDelivery, createAgentRuntime, processMessage } from '@na-regua/agent'
import {
  AGORA,
  createPhrasebookModel,
  criarLojaDeTeste,
  ctxDaEmpresa,
} from '@na-regua/agent/test-support'
import { describe, expect, it } from 'vitest'
import { createModelSwitch, isModelState } from './model-switch.js'

/** O dublê que cai e atrasa, dentro do Buddy de verdade — NR-427. */

function startConversation() {
  const shop = criarLojaDeTeste()
  const model = createModelSwitch()
  const runtime = createAgentRuntime({
    useCases: shop.useCases,
    model: createPhrasebookModel({ beforeAnswer: model.beforeAnswer }),
  })
  let requests = 0
  const say = async (text: string) => {
    requests += 1
    const ctx = ctxDaEmpresa()
    const reply = await processMessage(runtime, {
      text,
      requestId: `req-${requests}`,
      now: AGORA,
      channel: 'app',
      ctx,
    })
    await confirmDelivery(runtime, ctx.companyId, reply, AGORA)
    return reply.text
  }
  return { say, shop, model }
}

const FAILURE = /não consegui responder agora/

describe('o modelo dublê da campanha', () => {
  it('fora do ar, falha sem gravar, e volta a responder', async () => {
    const { say, shop, model } = startConversation()

    model.set('down')
    expect(await say('vende 2 café no pix')).toMatch(FAILURE)
    expect(model.read().affected).toBeGreaterThan(0)
    expect(shop.gravacoes).toEqual([])

    model.set('up')
    expect(await say('vende 2 café no pix')).toContain('Posso?')
  })

  it('caindo depois da ferramenta, a gravação já aconteceu', async () => {
    const { say, shop, model } = startConversation()
    await say('vende 2 café no pix')

    model.set('down-after-tool')
    expect(await say('pode')).toContain('ficou registrado')
    expect(model.read().affected).toBeGreaterThan(0)
    expect(shop.gravacoes).toHaveLength(1)
  })

  it('segurado, só responde quando o estado muda', async () => {
    const { say, model } = startConversation()
    model.set('held')
    let hasAnswered = false
    const answer = say('quanto tenho de café?').then((text) => {
      hasAnswered = true
      return text
    })
    await expect.poll(() => model.read().affected).toBe(1)
    expect(hasAnswered).toBe(false)

    model.set('up')
    expect(await answer).toContain('no estoque')
  })

  it('só aceita os estados que existem', () => {
    expect(['up', 'down', 'down-after-tool', 'held'].every(isModelState)).toBe(true)
    expect([undefined, '', 'toString', 'caiu'].some(isModelState)).toBe(false)
  })
})
