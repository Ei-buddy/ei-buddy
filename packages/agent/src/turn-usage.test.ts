import { Agent } from '@mastra/core/agent'
import { createTool } from '@mastra/core/tools'
import type { AiTurnRepository, NewAiTurn } from '@na-regua/core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import type { ConversarInput } from './buddy-brain.js'
import { InMemoryConfirmations } from './confirmations.js'
import { createAgentRuntime } from './create-runtime.js'
import { FRASE_DE_FALHA, processMessage } from './process-message.js'
import { confirmDelivery } from './proposal-delivery.js'
import { criarLojaDeTeste } from './test-support/loja-de-teste.js'
import { roteiroDoModelo, type EtapaRoteirizada } from './test-support/mock-model.js'
import { modelName } from './turn-usage.js'
import type { AgentUseCases } from './catalog.js'

/**
 * Um registro por turno, com o Agent real do Mastra e o modelo dublê — NR-408.
 *
 * O consumo é DIFERENTE em cada etapa de propósito: com valores iguais, ler só a
 * última etapa e multiplicar passaria no teste.
 */

const PEER = '5511999990000'
const LUNA = 'openai/gpt-6-luna'
/* Dentro da vigência do preço, que começa em 2026-11-16. */
const AGORA = new Date('2026-12-22T12:00:00.000Z')

const consulta = { tool: 'check_stock', args: { query: 'café' } } as const
const venda = (quantity = 1) =>
  ({
    tool: 'create_sale',
    args: {
      customerId: 'Maria',
      items: [{ productId: 'café', quantity }],
      payments: [{ method: 'pix' }],
    },
  }) as const

function consumo(inputTokens: number, cachedInputTokens: number, outputTokens: number) {
  return { usage: { inputTokens, cachedInputTokens, outputTokens } }
}

type Opcoes = {
  readonly modelId?: string
  readonly aiTurns?: Pick<AiTurnRepository, 'record'>
  readonly useCases?: Partial<AgentUseCases>
}

function montar(etapas: readonly EtapaRoteirizada[], opcoes: Opcoes = {}) {
  const gravados: NewAiTurn[] = []
  const loja = criarLojaDeTeste()
  const { modelo, chamadas } = roteiroDoModelo(etapas, opcoes.modelId ?? LUNA)
  const runtime = createAgentRuntime({
    model: modelo,
    useCases: { ...loja.useCases, ...opcoes.useCases },
    confirmations: new InMemoryConfirmations(),
    aiTurns: opcoes.aiTurns ?? { record: async (t) => void gravados.push(t) },
    peers: {
      resolve: async (peer) =>
        peer === PEER ? { companyId: 'emp-A', userId: 'user-A', role: 'owner' } : null,
    },
  })
  const falar = async (text: string) => {
    const reply = await processMessage(runtime, {
      text,
      requestId: 'req-1',
      now: AGORA,
      sentAt: AGORA,
      channel: 'whatsapp',
      peer: PEER,
    })
    await confirmDelivery(runtime, 'emp-A', reply, AGORA)
    return reply
  }
  return { runtime, falar, gravados, loja, chamadas }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('um registro por turno, com a soma das etapas', () => {
  it('3 etapas geram um registro com a soma, o modelo e o custo', async () => {
    const { falar, gravados } = montar([
      { ...consulta, ...consumo(10_000, 0, 50) },
      { ...consulta, ...consumo(11_000, 9_000, 60) },
      { texto: 'Tem café a R$ 25,00.', ...consumo(12_000, 10_000, 70) },
    ])
    await falar('tem café?')

    expect(gravados).toEqual([
      {
        companyId: 'emp-A',
        actorId: 'user-A',
        channel: 'whatsapp',
        model: LUNA,
        steps: 3,
        inputTokens: 33_000,
        cachedInputTokens: 19_000,
        outputTokens: 180,
        /* 14.000 x 0,10 + 19.000 x 0,01 + 180 x 0,50. */
        costUsdMicros: 1_400 + 190 + 90,
        durationMs: expect.any(Number),
        outcome: 'answered',
        occurredAt: AGORA,
      },
    ])
  })

  it('a resposta que o processador mandou refazer também foi paga, e conta', async () => {
    const { falar, gravados } = montar([
      { texto: '', ...consumo(1_000, 0, 10) },
      { texto: 'Oi!', ...consumo(2_000, 500, 20) },
    ])
    await falar('oi')
    expect(gravados).toMatchObject([
      {
        steps: 2,
        inputTokens: 3_000,
        cachedInputTokens: 500,
        outputTokens: 30,
        outcome: 'answered',
      },
    ])
  })

  it('provedor que cai na 3a etapa: as duas primeiras ficam gravadas, como falha', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { falar, gravados } = montar([
      { ...consulta, ...consumo(10_000, 0, 50) },
      { ...consulta, ...consumo(11_000, 9_000, 60) },
      { erro: 'ECONNRESET' },
    ])
    expect((await falar('tem café?')).text).toBe(FRASE_DE_FALHA)
    expect(gravados).toMatchObject([
      {
        steps: 2,
        inputTokens: 21_000,
        cachedInputTokens: 9_000,
        outputTokens: 110,
        costUsdMicros: 1_200 + 90 + 55,
        outcome: 'failed',
      },
    ])
  })

  it('recusa na primeira chamada: não chama de novo, e o turno não consumiu nada — TRI-007', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { falar, gravados, chamadas } = montar([{ erro: 'Incorrect API key provided' }])

    expect((await falar('oi')).text).toBe(FRASE_DE_FALHA)

    expect(chamadas).toHaveLength(1)
    expect(gravados).toMatchObject([
      { steps: 0, inputTokens: 0, outputTokens: 0, costUsdMicros: 0, outcome: 'failed' },
    ])
  })

  it('modelo sem preço grava os tokens e o custo fica nulo', async () => {
    const { falar, gravados } = montar([{ texto: 'Oi!', ...consumo(1_000, 0, 10) }], {
      modelId: 'openai/modelo-novo',
    })
    await falar('oi')
    expect(gravados).toMatchObject([
      { model: 'openai/modelo-novo', inputTokens: 1_000, outputTokens: 10, costUsdMicros: null },
    ])
  })

  it('etapa sem consumo informado: guarda o que se sabe e não inventa o custo', async () => {
    const { falar, gravados } = montar([
      { ...consulta, ...consumo(10_000, 0, 50) },
      { texto: 'Tem.', usage: { inputTokens: undefined, outputTokens: undefined } },
    ])
    await falar('tem café?')
    expect(gravados).toMatchObject([{ steps: 2, inputTokens: 10_000, costUsdMicros: null }])
  })

  it('mede a duração do turno', async () => {
    const { runtime, falar, gravados } = montar([])
    const brain = {
      conversar: async (_input: ConversarInput) => {
        vi.advanceTimersByTime(1_500)
        return {
          texto: 'Oi!',
          snapshot: { v: 2 as const, entidades: [] },
          usage: {
            model: LUNA,
            steps: 1,
            inputTokens: 1,
            cachedInputTokens: 0,
            outputTokens: 1,
            isComplete: true,
          },
          outcome: 'answered' as const,
        }
      },
    }
    vi.useFakeTimers({ toFake: ['performance'] })
    try {
      Object.assign(runtime, { brain })
      await falar('oi')
    } finally {
      vi.useRealTimers()
    }
    expect(gravados[0]?.durationMs).toBe(1_500)
  })

  it('nenhum texto da conversa chega ao registro', async () => {
    const { falar, gravados } = montar([
      { ...consulta, ...consumo(10, 0, 5) },
      { texto: 'Resposta sigilosa do café.', ...consumo(20, 0, 5) },
    ])
    await falar('pergunta sigilosa: tem café?')
    expect(gravados).toHaveLength(1)
    expect(JSON.stringify(gravados)).not.toMatch(/sigilosa|café/)
  })

  it('número não vinculado e foto não passam pelo modelo e não geram registro', async () => {
    const { runtime, gravados } = montar([])
    const base = { text: 'oi', requestId: 'r', now: AGORA, channel: 'whatsapp' as const }
    await processMessage(runtime, { ...base, peer: '5500000000000' })
    await processMessage(runtime, {
      ...base,
      peer: PEER,
      image: { mimeType: 'image/png', bytes: new Uint8Array([1]) },
    })
    expect(gravados).toEqual([])
  })
})

/* Contrato do Mastra, e não nosso: se uma versão nova mudar a soma ou parar de
   avisar cada etapa, é aqui que se descobre, e não na fatura. */
describe('consumo que o Mastra devolve no laço de várias etapas', () => {
  it('usage e totalUsage somam as etapas, e onStepFinish traz cada uma', async () => {
    const { modelo } = roteiroDoModelo([
      { tool: 'nada', ...consumo(100, 0, 1) },
      { texto: 'fim', ...consumo(400, 300, 4) },
    ])
    const agent = new Agent({
      id: 'contrato',
      name: 'contrato',
      instructions: 'x',
      model: modelo,
      tools: {
        nada: createTool({
          id: 'nada',
          description: 'x',
          inputSchema: z.object({}),
          execute: async () => ({}),
        }),
      },
    })
    const etapas: (number | undefined)[] = []
    const r = await agent.generate('oi', {
      onStepFinish: (e) => void etapas.push(e.usage?.inputTokens),
    })

    const soma = { inputTokens: 500, cachedInputTokens: 300, outputTokens: 5 }
    expect(r.usage).toMatchObject(soma)
    expect(r.totalUsage).toMatchObject(soma)
    expect(etapas).toEqual([100, 400])
  })
})

describe('gravar o custo nunca atrapalha a resposta', () => {
  it('falha ao gravar: a dona recebe a resposta, e o log não leva dado pessoal', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const erro = Object.assign(new Error('Failing row contains (Maria, 41999990000)'), {
      code: '23514',
    })
    const { falar } = montar([{ texto: 'Tem café a R$ 25,00.' }], {
      aiTurns: { record: () => Promise.reject(erro) },
    })

    expect(await falar('tem café?')).toEqual({ kind: 'answer', text: 'Tem café a R$ 25,00.' })
    await vi.waitFor(() => expect(log).toHaveBeenCalled())
    const escrito = JSON.stringify(log.mock.calls)
    expect(escrito).toContain('emp-A')
    expect(escrito).toContain('23514')
    expect(escrito).not.toMatch(/Maria|41999990000|café/)
  })

  it('banco que não responde não segura a resposta', async () => {
    const { falar } = montar([{ texto: 'Tem café a R$ 25,00.' }], {
      aiTurns: { record: () => new Promise(() => undefined) },
    })
    expect((await falar('tem café?')).text).toBe('Tem café a R$ 25,00.')
  })
})

describe('desfecho do turno', () => {
  const PROPOR: readonly EtapaRoteirizada[] = [
    venda(),
    { texto: 'Vou registrar 1 café pra Maria no pix. Posso confirmar?' },
  ]

  async function desfechos(
    etapas: readonly EtapaRoteirizada[],
    falas: readonly string[],
    opcoes: Opcoes = {},
  ) {
    const montado = montar(etapas, opcoes)
    for (const fala of falas) await montado.falar(fala)
    return { ...montado, outcomes: montado.gravados.map((t) => t.outcome) }
  }

  it('proposta e aceite: proposed, depois recorded', async () => {
    const { outcomes, loja } = await desfechos(
      [...PROPOR, { tool: 'accept_proposal' }, { texto: 'Pronto, venda registrada.' }],
      ['vende um café pra Maria no pix', 'fechou'],
    )
    expect(outcomes).toEqual(['proposed', 'recorded'])
    expect(loja.gravacoes).toHaveLength(1)
  })

  it('proposta refeita com outro dado: corrected', async () => {
    const { outcomes } = await desfechos(
      [...PROPOR, venda(3), { texto: 'Então são 3 cafés no pix. Posso confirmar?' }],
      ['vende um café pra Maria no pix', 'não, são 3'],
    )
    expect(outcomes).toEqual(['proposed', 'corrected'])
  })

  it('aceite com ressalva, barrado pela trava: corrected', async () => {
    const { outcomes, loja } = await desfechos(
      [...PROPOR, { tool: 'accept_proposal' }, { texto: 'Certo, qual é a quantidade?' }],
      ['vende um café pra Maria no pix', 'pode, mas troca a quantidade'],
    )
    expect(outcomes).toEqual(['proposed', 'corrected'])
    expect(loja.gravacoes).toEqual([])
  })

  it('cancelou e refez o mesmo pedido: corrected', async () => {
    const { outcomes } = await desfechos(
      [...PROPOR, { tool: 'cancel_proposal' }, venda(3), { texto: 'São 3. Posso confirmar?' }],
      ['vende um café pra Maria no pix', 'não, são 3'],
    )
    expect(outcomes).toEqual(['proposed', 'corrected'])
  })

  it('recusa sem correção: declined', async () => {
    const { outcomes } = await desfechos(
      [...PROPOR, { tool: 'cancel_proposal' }, { texto: 'Tudo bem, não registrei.' }],
      ['vende um café pra Maria no pix', 'deixa pra lá'],
    )
    expect(outcomes).toEqual(['proposed', 'declined'])
  })

  it('mudar de assunto com proposta aberta não é correção: answered', async () => {
    const { outcomes } = await desfechos(
      [...PROPOR, consulta, { texto: 'Tem café em grãos.' }],
      ['vende um café pra Maria no pix', 'tem café?'],
    )
    expect(outcomes).toEqual(['proposed', 'answered'])
  })

  it('consulta que quebrou é falha, mesmo com o modelo pedindo desculpa', async () => {
    const { outcomes } = await desfechos(
      [consulta, { texto: 'Não consegui consultar agora.' }],
      ['tem café?'],
      { useCases: { checkStockByQuery: () => Promise.reject(new Error('banco fora')) } },
    )
    expect(outcomes).toEqual(['failed'])
  })

  it('gravação que quebrou é falha, mesmo se outra consulta der certo depois', async () => {
    const { outcomes } = await desfechos(
      [...PROPOR, { tool: 'accept_proposal' }, consulta, { texto: 'Não consegui registrar.' }],
      ['vende um café pra Maria no pix', 'fechou'],
      { useCases: { registerSale: () => Promise.reject(new Error('banco fora')) } },
    )
    expect(outcomes).toEqual(['proposed', 'failed'])
  })

  it('modelo que termina sem texto é falha', async () => {
    const { outcomes } = await desfechos([{ texto: '' }, { texto: '' }], ['oi'])
    expect(outcomes).toEqual(['failed'])
  })
})

describe('modelName', () => {
  it.each([
    [LUNA, LUNA],
    [{ id: LUNA, apiKey: 'sk-de-teste' }, LUNA],
    [{ modelId: LUNA }, LUNA],
    [() => LUNA, 'unknown'],
    [undefined, 'unknown'],
  ])('%o vira %s', (model, esperado) => {
    expect(modelName(model)).toBe(esperado)
  })
})
