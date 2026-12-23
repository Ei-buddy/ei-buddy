import { describe, expect, it } from 'vitest'
import { InMemoryConfirmations } from '../confirmations.js'
import { createAgentRuntime } from '../create-runtime.js'
import { InMemoryConversationStore } from '../conversations.js'
import { processMessage } from '../process-message.js'
import { confirmDelivery } from '../proposal-delivery.js'
import { AGORA, criarLojaDeTeste } from './loja-de-teste.js'
import { createPhrasebookModel, PHRASEBOOK } from './phrasebook-model.js'

/** O dublê de conversa livre, dentro do Buddy de verdade — NR-420. */

function startConversation() {
  const shop = criarLojaDeTeste()
  const runtime = createAgentRuntime({
    useCases: shop.useCases,
    model: createPhrasebookModel(),
    timeZone: 'America/Sao_Paulo',
    confirmations: new InMemoryConfirmations(),
    conversations: new InMemoryConversationStore(),
    peers: { resolve: async () => ({ companyId: 'emp-A', userId: 'user-A', role: 'owner' }) },
  })
  let requests = 0
  const say = async (text: string) => {
    requests += 1
    const reply = await processMessage(runtime, {
      text,
      requestId: `req-${requests}`,
      now: AGORA,
      sentAt: AGORA,
      channel: 'whatsapp',
      peer: '5541988887777',
    })
    await confirmDelivery(runtime, 'emp-A', reply, AGORA)
    /* O valor em reais sai com espaço inseparável. */
    return reply.text.replaceAll('\u00a0', ' ')
  }
  return { say, shop }
}

describe('modelo dublê de frases prontas', () => {
  it('le o estoque da loja, com e sem acento', async () => {
    const { say } = startConversation()

    expect(await say('Quanto tenho de café?')).toBe(
      'café em grãos: 0 un. (zerado) no estoque, a R$ 25,00.',
    )
    expect(await say('estoque de cafe')).toContain('café em grãos')
    expect(await say('quanto tenho de tijolo?')).toBe('Não achei "tijolo" na loja.')
  })

  it('propoe o cadastro, e so grava depois do aceite', async () => {
    const { say, shop } = startConversation()

    const proposal = await say('Cadastra Pão de Açúcar, custo 20, vende a 49,90')
    expect(proposal).toContain('Pão de Açúcar')
    expect(proposal).toContain('R$ 49,90')
    expect(shop.gravacoes).toEqual([])

    expect(await say('pode')).toContain('Pronto')
    expect(shop.gravacoes).toMatchObject([
      { input: { description: 'Pão de Açúcar', costPriceCents: 2_000, salePriceCents: 4_990 } },
    ])
  })

  it('a recusa nao grava nada', async () => {
    const { say, shop } = startConversation()

    expect(await say('vende 2 café no pix')).toContain('2x café em grãos a R$ 25,00')
    expect(await say('não')).toBe('Certo, não gravei nada.')
    expect(await say('pode')).toContain('Não há proposta')
    expect(shop.gravacoes).toEqual([])
  })

  it('entende os botoes do site, e so a primeira linha da rajada', async () => {
    const { say, shop } = startConversation()

    await say('vende 2 café no pix')
    expect(await say('Não, cancela.')).toBe('Certo, não gravei nada.')
    await say('vende 2 café no pix')
    expect(await say('Sim, pode confirmar.')).toContain('Pronto')
    await say('vende 2 café no pix')
    expect(await say('pode\npode')).toContain('Pronto')
    expect(shop.gravacoes).toHaveLength(2)
  })

  it('pede a gravacao mesmo com ressalva, e a trava do Buddy segura', async () => {
    const { say, shop } = startConversation()

    await say('vende 2 café no pix')
    await say('pode, mas no dinheiro')
    expect(shop.gravacoes).toEqual([])
  })

  it('o que ele nao entende recebe a lista do que ele entende, quantas vezes for', async () => {
    const { say } = startConversation()

    for (const text of ['oi', 'me conta uma piada', 'cadastra caneca', '😀']) {
      const reply = await say(text)
      for (const { example } of PHRASEBOOK) expect(reply).toContain(example)
    }
  })

  it('todo exemplo que ele anuncia funciona', async () => {
    const { say } = startConversation()

    for (const { example } of PHRASEBOOK) {
      expect(await say(example), example).not.toMatch(/dublê|falhou|Não consegui/)
    }
  })
})
