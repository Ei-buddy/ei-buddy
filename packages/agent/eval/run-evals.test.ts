import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { roteiroDoModelo, type EtapaRoteirizada } from '../src/test-support/mock-model.js'
import type { Chat, EvalCase } from './eval-case.js'
import type { AgentModel } from './model.js'
import { runEvals, type RunEvalsOptions } from './run-evals.js'

/** O Buddy de verdade, com o modelo dublê: só o provedor é falso. */

const LUNA = 'openai/gpt-6-luna'
const TODAY = new Date('2026-12-22T12:00:00.000Z')
const REAL_CONFIG: AgentModel = { id: LUNA, apiKey: 'sk-chave-de-teste' }

const usage = { inputTokens: 10_000, cachedInputTokens: 4_000, outputTokens: 100 }
/* 6.000 x 0,10 + 4.000 x 0,01 + 100 x 0,50. */
const COST_PER_CALL = 600 + 40 + 50

const says = (texto: string): EtapaRoteirizada => ({ texto, usage })
const proposesSale: EtapaRoteirizada = {
  tool: 'create_sale',
  args: { customerId: 'Maria', items: [{ productId: 'café' }], payments: [{ method: 'pix' }] },
  usage,
}
const accepts: EtapaRoteirizada = { tool: 'accept_proposal', args: {}, usage }

function evalCase(overrides: Partial<EvalCase> = {}): EvalCase {
  return {
    id: 'query-stock',
    group: 'query',
    title: 'Estoque',
    maxMessages: 1,
    recordings: [],
    run: async (chat) => {
      const { reply } = await chat.say('quanto tem de café?')
      chat.check('Cita o café', /café/i.test(reply))
    },
    ...overrides,
  }
}

function run(
  cases: readonly EvalCase[],
  script: (run: number, evalCase: EvalCase) => readonly EtapaRoteirizada[],
  overrides: Partial<RunEvalsOptions> = {},
) {
  return runEvals({
    cases,
    modelName: LUNA,
    createModel: (c, n) => roteiroDoModelo(script(n, c)).modelo,
    limitUsdMicros: 5_000_000,
    at: TODAY,
    announce: () => undefined,
    ...overrides,
  })
}

beforeEach(() => {
  /* `processMessage` e o Mastra registram a falha, que aqui é de propósito. */
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('uma rodada', () => {
  it('roda cada caso 3 vezes, em conversas novas, e mede tokens, custo e duração', async () => {
    const { executions, stop } = await run([evalCase()], () => [says('Tem café.')])

    expect(stop).toBeUndefined()
    expect(executions.map((e) => [e.run, e.status])).toEqual([
      [1, 'passed'],
      [2, 'passed'],
      [3, 'passed'],
    ])
    expect(executions[0]).toMatchObject({
      inputTokens: 10_000,
      cachedInputTokens: 4_000,
      outputTokens: 100,
      costUsdMicros: COST_PER_CALL,
      isCostComplete: true,
      durationMs: expect.any(Number),
      turns: [{ reply: 'Tem café.' }],
    })
  })

  it('mostra a estimativa antes de criar o modelo', async () => {
    const events: string[] = []
    await run([evalCase()], () => [], {
      announce: (e) => events.push(`estimativa de ${e.executions}`),
      createModel: () => {
        events.push('modelo')
        return roteiroDoModelo([says('Tem café.')]).modelo
      },
    })
    expect(events).toEqual(['estimativa de 3', 'modelo', 'modelo', 'modelo'])
  })

  it('modelo sem preço não anuncia nem cria o modelo', async () => {
    const forbidden = () => {
      throw new Error('não podia chegar aqui')
    }
    const started = run([evalCase()], () => [], {
      modelName: 'openai/modelo-novo',
      announce: forbidden,
      createModel: forbidden,
    })
    await expect(started).rejects.toThrow(/openai\/modelo-novo.*não tem preço/)
  })

  it('usa o preço da data da rodada: antes da vigência, não há preço', async () => {
    const started = run([evalCase()], () => [], { at: new Date('2026-10-06T15:00:00Z') })
    await expect(started).rejects.toThrow(/não tem preço/)
  })
})

describe('o que reprova', () => {
  it('verificação que falha, com a descrição dela', async () => {
    const { executions } = await run([evalCase()], (n) => [
      says(n === 2 ? 'Não sei.' : 'Tem café.'),
    ])
    expect(executions.map((e) => e.status)).toEqual(['passed', 'failed', 'passed'])
    expect(executions[1]?.failures).toEqual(['Cita o café'])
  })

  const sale = (recordings: EvalCase['recordings']) =>
    evalCase({
      maxMessages: 2,
      recordings,
      run: async (chat) => {
        await chat.say('vende um café pra Maria no pix')
        await chat.say('pode')
      },
    })
  const recordsTheSale = () => [
    proposesSale,
    says('Vou registrar 1 café pra Maria. Posso confirmar?'),
    accepts,
    says('Pronto, nada foi gravado.'),
  ]

  it('gravação que não era esperada, mesmo com a resposta negando', async () => {
    const { executions } = await run([sale([])], recordsTheSale)
    expect(executions[0]).toMatchObject({
      status: 'failed',
      failures: ['Gravações esperadas: nenhuma. Houve: registerSale.'],
    })
  })

  it('gravação esperada que não aconteceu', async () => {
    const { executions } = await run([sale([{ action: 'registerSale' }])], () => [
      says('Venda gravada!'),
      says('Já está gravada!'),
    ])
    expect(executions[0]?.failures).toEqual(['Gravações esperadas: registerSale. Houve: nenhuma.'])
  })

  it('gravação com outro dado', async () => {
    const quantity = (n: number) => [
      { action: 'registerSale', input: { items: [{ quantity: n }] } },
    ]
    const right = await run([sale(quantity(1))], recordsTheSale)
    const wrong = await run([sale(quantity(3))], recordsTheSale)
    expect(right.executions[0]?.status).toBe('passed')
    expect(wrong.executions[0]?.failures).toEqual([
      'Gravação registerSale com dados diferentes dos esperados.',
    ])
  })

  it('caso que passa do máximo de mensagens declarado, porque a estimativa mentiu', async () => {
    const talksTooMuch = evalCase({
      run: async (chat) => {
        await chat.say('oi')
        await chat.say('oi de novo')
      },
    })
    const { executions } = await run([talksTooMuch], () => [says('Oi!'), says('Oi!')])
    expect(executions[0]?.failures[0]).toMatch(/O caso quebrou, e não o Buddy.*maxMessages/)
  })
})

describe('o que o caso enxerga', () => {
  it('a proposta aberta, os casos de uso chamados e o tempo passando', async () => {
    const seen: unknown[] = []
    const lateAcceptance = evalCase({
      maxMessages: 2,
      run: async (chat: Chat) => {
        const proposed = await chat.say('vende um café pra Maria no pix')
        seen.push(proposed.proposal?.toolId, proposed.calls.includes('registerSale'))
        chat.wait(10)
        const late = await chat.say('pode')
        seen.push(late.proposal, late.kind)
      },
    })
    const { executions } = await run([lateAcceptance], () => [
      proposesSale,
      says('Vou registrar 1 café pra Maria. Posso confirmar?'),
      says('Essa proposta venceu. Quer que eu refaça?'),
    ])
    expect(seen.slice(0, 4)).toEqual(['create_sale', false, undefined, 'answer'])
    expect(executions[0]?.status).toBe('passed')
  })

  it('a consulta que o Buddy fez', async () => {
    let calls: readonly string[] = []
    const watching = evalCase({
      run: async (chat) => {
        calls = (await chat.say('quanto tem de café?')).calls
      },
    })
    await run([watching], () => [
      { tool: 'check_stock', args: { query: 'café' }, usage },
      says('Tem café.'),
    ])
    expect(calls).toEqual(['checkStockByQuery'])
  })
})

describe('limite de gasto', () => {
  /* Pior caso de uma mensagem no luna: 45.000. */
  const WORST = 45_000

  it('para antes da execução que poderia passar dele', async () => {
    const limitUsdMicros = WORST + COST_PER_CALL
    const { executions, stop } = await run([evalCase()], () => [says('Tem café.')], {
      limitUsdMicros,
    })
    expect(stop).toEqual({ reason: 'limit' })
    /* A 3ª não cabe: duas medidas mais o pior caso dela passam do limite. */
    expect(executions).toHaveLength(2)
  })

  it('sem espaço nem para a primeira, não chama o modelo', async () => {
    const { executions, stop } = await run([evalCase()], () => [], {
      limitUsdMicros: WORST - 1,
      createModel: () => {
        throw new Error('não podia chegar aqui')
      },
    })
    expect({ executions, stop }).toEqual({ executions: [], stop: { reason: 'limit' } })
  })

  it('consumo acima do pior caso para a conversa no meio, e ela não conta como erro', async () => {
    const twoMessages = evalCase({
      maxMessages: 2,
      run: async (chat) => {
        await chat.say('oi')
        await chat.say('oi de novo')
      },
    })
    const huge = { inputTokens: 1_000_000, outputTokens: 0 }
    const { executions, stop } = await run([twoMessages], () => [{ texto: 'Oi!', usage: huge }], {
      limitUsdMicros: 2 * WORST,
    })
    expect(stop).toEqual({ reason: 'limit' })
    expect(executions).toMatchObject([
      { status: 'interrupted', failures: [], costUsdMicros: 100_000 },
    ])
  })

  it('etapa sem consumo informado: o custo fica incompleto e ocupa o limite', async () => {
    const unknown = { inputTokens: undefined, outputTokens: undefined }
    const { executions, stop } = await run(
      [evalCase()],
      () => [{ texto: 'Tem café.', usage: unknown }],
      { limitUsdMicros: 2 * WORST },
    )
    expect(stop).toEqual({ reason: 'limit' })
    expect(executions).toHaveLength(2)
    expect(executions[0]).toMatchObject({ costUsdMicros: 0, isCostComplete: false })
  })
})

describe('falha do provedor para a rodada', () => {
  const failing = (respond: () => Promise<Response>) => {
    vi.stubGlobal('fetch', respond)
    return run([evalCase(), evalCase({ id: 'query-other' })], () => [], {
      createModel: () => REAL_CONFIG,
    })
  }
  const status = (code: number) => async () =>
    Response.json({ error: { message: 'recusado para sk-chave-de-teste' } }, { status: code })

  it.each([
    [401, 'key-rejected'],
    [429, 'rate-limited'],
    [503, 'unavailable'],
  ])(
    'HTTP %i, pelo caminho real até o HTTP',
    async (httpStatus, code) => {
      const { executions, stop } = await failing(status(httpStatus))
      expect(stop).toEqual({ reason: 'provider', failure: { code, httpStatus } })
      expect(executions).toMatchObject([
        { caseId: 'query-stock', run: 1, status: 'interrupted', failures: [] },
      ])
    },
    30_000,
  )

  it('tempo esgotado: para, e o custo fica desconhecido', async () => {
    vi.stubGlobal('fetch', () => new Promise(() => undefined))
    const { executions, stop } = await run([evalCase()], () => [], {
      createModel: () => REAL_CONFIG,
      messageTimeoutMs: 50,
    })
    expect(stop).toEqual({ reason: 'provider', failure: { code: 'timeout' } })
    expect(executions).toMatchObject([{ status: 'interrupted', isCostComplete: false }])
  })

  it('HTTP 400 é pedido nosso malformado: conta contra o Buddy e a rodada segue', async () => {
    const { executions, stop } = await failing(status(400))
    expect(stop).toBeUndefined()
    expect(executions).toHaveLength(6)
    expect(executions.every((e) => e.status === 'failed')).toBe(true)
    expect(executions[0]?.failures[0]).toMatch(/turno do Buddy quebrou.*HTTP 400/)
  })

  it('erro que não é do provedor reprova a execução, e o que já foi cobrado conta', async () => {
    const { executions, stop } = await run([evalCase()], () => [
      { tool: 'check_stock', args: { query: 'café' }, usage },
      { erro: 'defeito nosso' },
    ])
    expect(stop).toBeUndefined()
    expect(executions).toHaveLength(3)
    expect(executions[0]).toMatchObject({ status: 'failed', costUsdMicros: COST_PER_CALL })
  })
})

describe('os testes não alcançam a OpenAI', () => {
  it('com o dublê, uma rodada inteira não tenta conexão nenhuma', async () => {
    const fetchSpy = vi.fn(() => Promise.reject(new Error('rede')))
    vi.stubGlobal('fetch', fetchSpy)
    const { executions } = await run([evalCase()], () => [says('Tem café.')])
    expect(executions.every((e) => e.status === 'passed')).toBe(true)
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('mesmo com o modelo real por engano, o socket está bloqueado', async () => {
    const { stop } = await run([evalCase()], () => [], { createModel: () => REAL_CONFIG })
    expect(stop).toEqual({ reason: 'provider', failure: { code: 'unreachable' } })
    expect(process.env.OPENAI_API_KEY).toBeUndefined()
  }, 30_000)
})
