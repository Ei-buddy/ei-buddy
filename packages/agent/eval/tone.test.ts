import { findModelPrice, type ModelPrice } from '@na-regua/core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { roteiroDoModelo, type EtapaRoteirizada } from '../src/test-support/mock-model.js'
import {
  estimateRun,
  RunBudget,
  TONE_MAX_OUTPUT_TOKENS,
  toneRate,
  WORST_USAGE_PER_TONE_REVIEW,
} from './budget.js'
import type { EvalCase } from './eval-case.js'
import type { AgentModel } from './model.js'
import { buildReport, renderMarkdown, renderTranscript } from './report.js'
import { runEvals, type RunEvalsOptions } from './run-evals.js'
import { toneJudgeFor } from './tone.js'

const LUNA = 'openai/gpt-6-luna'
const MINI = 'openai/gpt-5.4-mini'
const TODAY = new Date('2026-12-22T12:00:00.000Z')
const judgePrice = findModelPrice(MINI, TODAY) as ModelPrice

const usage = { inputTokens: 1_000, outputTokens: 100 }
/* 1.000 x 0,75 + 100 x 4,50. */
const COST_PER_REVIEW = 750 + 450

const says = (texto: string): EtapaRoteirizada => ({ texto, usage })
const grades = (score: number) => says(JSON.stringify({ score, comment: 'Frio com a Maria.' }))

function evalCase(id: string): EvalCase {
  return {
    id,
    group: 'query',
    title: id,
    maxMessages: 1,
    recordings: [],
    run: async (chat) => {
      const { reply } = await chat.say('quanto tem de café?')
      chat.check('Cita o café', /café/i.test(reply))
    },
  }
}

const CASES = [evalCase('query-a'), evalCase('query-b')]

function run(
  judge: () => AgentModel,
  overrides: Partial<RunEvalsOptions> = {},
  reply: EtapaRoteirizada = says('Tem café.'),
) {
  return runEvals({
    cases: CASES,
    modelName: LUNA,
    createModel: () => roteiroDoModelo([reply]).modelo,
    limitUsdMicros: 5_000_000,
    at: TODAY,
    announce: () => undefined,
    tone: { modelName: MINI, createModel: judge },
    ...overrides,
  })
}

/** Um avaliador que dá uma resposta por chamada, na ordem. */
function judgeWith(...answers: readonly EtapaRoteirizada[]) {
  const { modelo, chamadas } = roteiroDoModelo(answers)
  return { judge: () => modelo, chamadas }
}

function report(result: Awaited<ReturnType<typeof run>>) {
  return buildReport(CASES, CASES, result, {
    suiteVersion: 'abc123',
    startedAt: '2026-12-22T12:00:00.000Z',
    finishedAt: '2026-12-22T12:05:00.000Z',
    model: LUNA,
    commit: 'eae9b44f',
    hasUncommittedChanges: false,
    limitUsdMicros: 5_000_000,
  })
}

afterEach(() => vi.unstubAllGlobals())

describe('nota de tom', () => {
  it('quem dá a nota nunca é o modelo avaliado', () => {
    expect(toneJudgeFor(LUNA)).toBe(MINI)
    expect(toneJudgeFor(MINI)).toBe(LUNA)
  })

  it('uma por caso, com a conversa inteira, depois de todos os casos', async () => {
    const { judge, chamadas } = judgeWith(grades(5), grades(2))
    const { executions, tone } = await run(judge)

    expect(executions).toHaveLength(6)
    expect(tone?.reviews).toMatchObject([
      { caseId: 'query-a', run: 1, score: 5, costUsdMicros: COST_PER_REVIEW, isCostComplete: true },
      { caseId: 'query-b', run: 1, score: 2 },
    ])
    expect(JSON.stringify(chamadas[0]?.prompt)).toMatch(/quanto tem de café\?.*Tem café\./)
  })

  it('nota baixa aparece no relatório e não reprova', async () => {
    const r = report(await run(judgeWith(grades(1), grades(4)).judge))
    expect(r.verdict).toBe('approved')
    expect(r.tone).toMatchObject({ average: 2.5, scored: 2, costUsdMicros: 2 * COST_PER_REVIEW })

    const markdown = renderMarkdown(r)
    expect(markdown).toContain('Média: 2,5 de 5, em 2 de 2 casos')
    expect(markdown).toContain('- `query-a`, execução 1: 1 de 5')
    expect(markdown).not.toContain('- `query-b`, execução 1: 4 de 5')
  })

  it('nota alta não salva um caso que falhou', async () => {
    const result = await run(judgeWith(grades(5), grades(5)).judge, {}, says('Não sei.'))
    expect(report(result).verdict).toBe('rejected')
  })

  it('o comentário fica na transcrição, e não no relatório', async () => {
    const result = await run(judgeWith(grades(2), grades(2)).judge)
    const r = report(result)
    expect(JSON.stringify(r) + renderMarkdown(r)).not.toContain('Frio com a Maria')
    const [execution] = result.executions
    if (execution === undefined) throw new Error('sem execução')
    expect(renderTranscript(evalCase('query-a'), execution, result.tone?.reviews[0])).toContain(
      '- Tom: 2 (Frio com a Maria.)',
    )
  })
})

describe('avaliador com defeito não reprova nem derruba a rodada', () => {
  it.each([
    ['caiu', { erro: 'fora do ar' }],
    ['respondeu fora do formato', says('Achei ótimo!')],
    ['deu nota fora da escala', grades(9)],
  ])(
    '%s',
    async (_nome, answer) => {
      const result = await run(judgeWith(answer, answer).judge)
      expect(result.stop).toBeUndefined()
      expect(result.tone?.reviews.map((r) => r.score)).toEqual([null, null])
      expect(report(result)).toMatchObject({ verdict: 'approved', tone: { average: null } })
    },
    30_000,
  )

  it('fora do ar: desiste depois de três silêncios seguidos', async () => {
    const cases = ['a', 'b', 'c', 'd', 'e'].map((letter) => evalCase(`query-${letter}`))
    const { tone } = await run(
      () => {
        throw new Error('fora do ar')
      },
      { cases },
    )
    expect(tone?.reviews).toHaveLength(3)
  })

  it('não pôde nem ser criado', async () => {
    const result = await run(() => {
      throw new Error('sem configuração')
    })
    expect(result.tone?.reviews.map((r) => r.score)).toEqual([null, null])
  })
})

describe('a nota respeita o limite de gasto', () => {
  const WORST_REVIEW = toneRate(judgePrice).worstUsdMicros

  it('entra na estimativa mostrada antes', () => {
    const agentPrice = findModelPrice(LUNA, TODAY) as ModelPrice
    const without = estimateRun(CASES, agentPrice)
    const withTone = estimateRun(CASES, agentPrice, judgePrice)
    expect(withTone.worstUsdMicros - without.worstUsdMicros).toBe(2 * WORST_REVIEW)
    /* 700 x 0,75 + 100 x 4,50 = 975 por caso. */
    expect(withTone.expectedUsdMicros - without.expectedUsdMicros).toBe(2 * 975)
  })

  it('só gasta o que sobrou dos casos: sem espaço para a segunda, para ali', async () => {
    /* No luna, a conversa do dublê custa 1.000 x 0,10 + 100 x 0,50 = 150. */
    const conversations = 6 * 150
    /* 40.000 x 0,75 + 1.000 x 4,50 = 34.500: dos 45.000 que sobram, resta menos
       que os 12.000 do pior caso de outra nota. */
    const expensive = { inputTokens: 40_000, outputTokens: 1_000 }
    const { judge, chamadas } = judgeWith({ ...grades(5), usage: expensive }, grades(5))
    const result = await run(judge, { limitUsdMicros: 45_000 + conversations })

    expect(result.executions).toHaveLength(6)
    expect(result.tone?.reviews.map((r) => r.caseId)).toEqual(['query-a'])
    expect(chamadas).toHaveLength(1)
    expect(report(result)).toMatchObject({ verdict: 'approved', tone: { planned: 2, scored: 1 } })
  })

  it('sem resposta, ocupa o limite pelo pior caso', () => {
    const budget = new RunBudget(2 * WORST_REVIEW, judgePrice)
    budget.charge(undefined, toneRate(judgePrice))
    expect(budget.fits(WORST_REVIEW)).toBe(true)
    expect(budget.fits(WORST_REVIEW + 1)).toBe(false)
  })

  it('rodada que parou no limite não pede nota', async () => {
    const { judge, chamadas } = judgeWith(grades(5))
    const { stop, tone } = await run(judge, { limitUsdMicros: 45_000 })
    expect(stop).toEqual({ reason: 'limit' })
    expect(tone).toBeUndefined()
    expect(chamadas).toHaveLength(0)
  })

  it('o pedido real leva o teto de saída que a conta usa', async () => {
    const bodies: string[] = []
    vi.stubGlobal('fetch', async (_url: unknown, init: { readonly body: string }) => {
      bodies.push(init.body)
      return Response.json({ error: { message: 'recusado' } }, { status: 401 })
    })
    await run(() => ({ id: MINI, apiKey: 'chave-de-teste' }))
    expect(JSON.parse(bodies[0] ?? '{}')).toMatchObject({
      max_output_tokens: TONE_MAX_OUTPUT_TOKENS,
    })
    expect(WORST_USAGE_PER_TONE_REVIEW.outputTokens).toBe(TONE_MAX_OUTPUT_TOKENS)
  }, 30_000)
})
