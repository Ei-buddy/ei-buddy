import type { AiTurnRepository, NewAiTurn } from '@na-regua/core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TEXTO_TETO_IA } from './catalog.js'
import { InMemoryConfirmations } from './confirmations.js'
import { InMemoryConversationStore } from './conversations.js'
import { createAgentRuntime } from './create-runtime.js'
import { processMessage } from './process-message.js'
import { AGORA, criarLojaDeTeste } from './test-support/loja-de-teste.js'
import { roteiroDoModelo, type EtapaRoteirizada } from './test-support/mock-model.js'

/**
 * O teto de IA na conversa — NR-409, FR-020, RNF-073.
 *
 * O consumo vem de fora do runtime, como em producao: quem soma o mes de
 * verdade e o banco, em `packages/db/src/ai-turns.test.ts`.
 */
const PEER = '5511999990000'
const CHAVE = `wa:emp-A:${PEER}`
const CENTAVO = 10_000

const PROPOR: readonly EtapaRoteirizada[] = [
  {
    tool: 'create_sale',
    args: {
      customerId: 'Maria',
      items: [{ productId: 'café', quantity: 1 }],
      payments: [{ method: 'pix' }],
    },
  },
  { texto: 'Uma venda no pix pra Maria. Posso confirmar?' },
]

type Opcoes = {
  readonly centavos?: number
  readonly monthlyUsage?: AiTurnRepository['monthlyUsage']
}

function montar(etapas: readonly EtapaRoteirizada[], opcoes: Opcoes = {}) {
  const turnos: NewAiTurn[] = []
  const consumo = { costUsdMicros: 0, unpricedTurns: 0 }
  const loja = criarLojaDeTeste()
  const conversations = new InMemoryConversationStore()
  const { modelo, chamadas } = roteiroDoModelo(etapas)
  const runtime = createAgentRuntime({
    model: modelo,
    useCases: loja.useCases,
    confirmations: new InMemoryConfirmations(),
    conversations,
    aiTurns: { record: async (t) => void turnos.push(t) },
    ...(opcoes.centavos === undefined
      ? {}
      : {
          aiBudget: {
            monthlyBudgetUsdCents: opcoes.centavos,
            aiTurns: { monthlyUsage: opcoes.monthlyUsage ?? (async () => consumo) },
          },
        }),
    peers: { resolve: async () => ({ companyId: 'emp-A', userId: 'user-A', role: 'owner' }) },
  })
  const falar = (text: string) =>
    processMessage(runtime, {
      text,
      requestId: 'req-1',
      now: AGORA,
      channel: 'whatsapp',
      peer: PEER,
    })
  const mensagens = async () =>
    (await conversations.loadActive('emp-A', CHAVE, AGORA))?.messages.length ?? 0
  return { falar, turnos, consumo, loja, chamadas, mensagens }
}

let avisos: ReturnType<typeof vi.spyOn>
let erros: ReturnType<typeof vi.spyOn>
beforeEach(() => {
  avisos = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  erros = vi.spyOn(console, 'error').mockImplementation(() => undefined)
})
afterEach(() => {
  vi.restoreAllMocks()
})

describe('teto de IA', () => {
  it('ao estourar, a dona recebe o aviso e nada é gravado, nem a venda que ela aceitou', async () => {
    const m = montar([...PROPOR, { tool: 'accept_proposal' }, { texto: 'Registrado.' }], {
      centavos: 2,
    })
    await m.falar('vende um café pra Maria no pix')
    m.consumo.costUsdMicros = 2 * CENTAVO
    const antes = {
      chamadas: m.chamadas.length,
      turnos: m.turnos.length,
      msgs: await m.mensagens(),
    }

    expect(await m.falar('fechou')).toEqual({ kind: 'answer', text: TEXTO_TETO_IA })
    expect(m.loja.gravacoes).toEqual([])
    expect({
      chamadas: m.chamadas.length,
      turnos: m.turnos.length,
      msgs: await m.mensagens(),
    }).toEqual(antes)
    expect(antes).toEqual({ chamadas: 2, turnos: 1, msgs: 2 })
  })

  it('abaixo do teto a conversa segue', async () => {
    const m = montar([{ texto: 'Oi!' }], { centavos: 2 })
    m.consumo.costUsdMicros = 2 * CENTAVO - 1
    expect((await m.falar('oi')).text).toBe('Oi!')
  })

  it('sem teto configurado ninguém é bloqueado', async () => {
    const m = montar([{ texto: 'Oi!' }])
    m.consumo.costUsdMicros = Number.MAX_SAFE_INTEGER
    expect((await m.falar('oi')).text).toBe('Oi!')
  })
})

describe('consumo sem preço', () => {
  it('não bloqueia, e o log diz quantos turnos o teto não enxerga', async () => {
    const m = montar([{ texto: 'Oi!' }], { centavos: 1 })
    m.consumo.unpricedTurns = 9
    expect((await m.falar('oi')).text).toBe('Oi!')
    expect(JSON.stringify(avisos.mock.calls)).toMatch(/companyId=emp-A .*turnosSemPreco=9/)
  })

  it('aparece no log também com o teto desligado', async () => {
    const m = montar([{ texto: 'Oi!' }])
    await m.falar('oi')
    await vi.waitFor(() => expect(avisos).toHaveBeenCalled())
    expect(JSON.stringify(avisos.mock.calls)).toMatch(
      /Turno sem preco companyId=emp-A .*modelo=openai\/modelo-de-teste/,
    )
  })
})

it('consumo que não pode ser lido não derruba a conversa, e o log só leva o código', async () => {
  const erro = Object.assign(new Error('detalhe interno da linha'), { code: '57014' })
  const m = montar([{ texto: 'Oi!' }], {
    centavos: 1,
    monthlyUsage: () => Promise.reject(erro),
  })
  expect((await m.falar('oi')).text).toBe('Oi!')
  const escrito = JSON.stringify(erros.mock.calls)
  expect(escrito).toMatch(/companyId=emp-A requestId=req-1 codigo=57014/)
  expect(escrito).not.toContain('detalhe interno')
})
