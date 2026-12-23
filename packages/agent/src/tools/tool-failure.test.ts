import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentUseCases } from '../catalog.js'
import { InMemoryConfirmations } from '../confirmations.js'
import { createAgentRuntime } from '../create-runtime.js'
import { processMessage } from '../process-message.js'
import { confirmDelivery } from '../proposal-delivery.js'
import { AGORA, criarLojaDeTeste } from '../test-support/loja-de-teste.js'
import { roteiroDoModelo, type EtapaRoteirizada } from '../test-support/mock-model.js'
import type { ReportAgentFailure } from '../report-failure.js'
import { FALHA_DA_FERRAMENTA } from './shared.js'

/**
 * O que o modelo recebe quando uma ferramenta quebra — RNF-034.
 *
 * Com o Agent real do Mastra, porque e ele quem transforma a excecao em
 * resultado. O erro imita o do driver do Postgres: dado na mensagem, na causa e
 * no `detail`, cada um com um valor diferente para se saber por onde passou.
 */
const CPF = '111.444.777-35'
const TELEFONE = '41999990000'
const NOME = 'Fulana Ficticia'
const DADO_PESSOAL = new RegExp([CPF, TELEFONE, NOME].join('|'))
const CODIGO = '23514'

function erroDoBanco(): Error {
  return Object.assign(
    new Error(`Failing row contains (${CPF})`, { cause: new Error(`telefone ${TELEFONE}`) }),
    { code: CODIGO, detail: `Key (name)=(${NOME}) already exists.` },
  )
}
const quebra = () => Promise.reject(erroDoBanco())

class ConfirmacoesQueQuebram extends InMemoryConfirmations {
  constructor(private readonly metodo: 'put' | 'resolve') {
    super()
  }
  override put(...args: Parameters<InMemoryConfirmations['put']>): Promise<void> {
    return this.metodo === 'put' ? quebra() : super.put(...args)
  }
  override resolve(...args: Parameters<InMemoryConfirmations['resolve']>): Promise<boolean> {
    return this.metodo === 'resolve' ? quebra() : super.resolve(...args)
  }
}

const VENDA: EtapaRoteirizada = {
  tool: 'create_sale',
  args: {
    customerId: 'Maria',
    items: [{ productId: 'café', quantity: 1 }],
    payments: [{ method: 'pix' }],
  },
}
const PROPOR: readonly EtapaRoteirizada[] = [VENDA, { texto: 'Uma venda no pix. Posso confirmar?' }]
const PEDIDO = 'vende um café pra Maria no pix'

type Caso = {
  readonly ferramenta: string
  /** O que o time precisa saber que quebrou, quando nao e a propria ferramenta. */
  readonly relatada?: string
  readonly etapas: readonly EtapaRoteirizada[]
  readonly falas: readonly string[]
  readonly useCases?: Partial<AgentUseCases>
  readonly confirmations?: InMemoryConfirmations
}

const CASOS: readonly Caso[] = [
  {
    ferramenta: 'check_stock',
    etapas: [{ tool: 'check_stock', args: { query: 'café' } }],
    falas: ['tem café?'],
    useCases: { checkStockByQuery: quebra },
  },
  {
    ferramenta: 'create_sale',
    etapas: [VENDA],
    falas: [PEDIDO],
    confirmations: new ConfirmacoesQueQuebram('put'),
  },
  {
    ferramenta: 'accept_proposal',
    relatada: 'create_sale',
    etapas: [...PROPOR, { tool: 'accept_proposal' }],
    falas: [PEDIDO, 'fechou'],
    useCases: { registerSale: quebra },
  },
  {
    ferramenta: 'cancel_proposal',
    etapas: [...PROPOR, { tool: 'cancel_proposal' }],
    falas: [PEDIDO, 'deixa pra lá'],
    confirmations: new ConfirmacoesQueQuebram('resolve'),
  },
]

async function rodar(caso: Caso) {
  const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
  const { modelo, chamadas } = roteiroDoModelo([
    ...caso.etapas,
    { texto: 'Não consegui agora. Tenta de novo em instantes?' },
  ])
  const outcomes: string[] = []
  const reportFailure = vi.fn<ReportAgentFailure>(() => {
    throw new Error('o destino do aviso tambem quebrou')
  })
  const runtime = createAgentRuntime({
    model: modelo,
    useCases: { ...criarLojaDeTeste().useCases, ...caso.useCases },
    confirmations: caso.confirmations ?? new InMemoryConfirmations(),
    aiTurns: { record: async (t) => void outcomes.push(t.outcome) },
    reportFailure,
  })
  for (const text of caso.falas) {
    const reply = await processMessage(runtime, {
      text,
      requestId: 'req-1',
      now: AGORA,
      channel: 'app',
      ctx: {
        companyId: 'emp-A',
        userId: 'user-A',
        role: 'owner',
        channel: 'app',
        requestId: 'req-1',
        now: AGORA,
      },
    }).catch(() => undefined)
    if (reply !== undefined) await confirmDelivery(runtime, 'emp-A', reply, AGORA)
  }
  return {
    chamadas,
    outcomes,
    reportFailure,
    escrito: log.mock.calls.flat().map(String).join('\n'),
  }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe.each(CASOS)('$ferramenta quebra com dado pessoal no erro', (caso) => {
  it('o modelo recebe só a frase fixa', async () => {
    const { chamadas } = await rodar(caso)
    expect(chamadas).toHaveLength(caso.etapas.length + 1)
    const recebido = JSON.stringify(chamadas)
    expect(recebido).toContain(`"error-text","value":"${FALHA_DA_FERRAMENTA}"`)
    expect(recebido).not.toMatch(DADO_PESSOAL)
    expect(recebido).not.toContain('Failing row')
  })

  it('o log leva o código e os IDs, e nada do erro', async () => {
    const { escrito } = await rodar(caso)
    expect(escrito).toContain(
      `ferramenta=${caso.ferramenta} companyId=emp-A requestId=req-1 codigo=${CODIGO}`,
    )
    expect(escrito).not.toMatch(DADO_PESSOAL)
  })

  it('o time e avisado uma vez, com o erro original e de quem foi — NR-401', async () => {
    const { reportFailure } = await rodar(caso)
    expect(reportFailure).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ code: CODIGO }),
      expect.objectContaining({ companyId: 'emp-A', userId: 'user-A', requestId: 'req-1' }),
      caso.relatada ?? caso.ferramenta,
    )
  })

  it('o turno termina como falha', async () => {
    const { outcomes } = await rodar(caso)
    expect(outcomes.at(-1)).toBe('failed')
  })
})
