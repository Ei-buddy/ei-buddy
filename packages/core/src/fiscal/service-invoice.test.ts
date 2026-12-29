import {
  ErroDeIntegracao,
  type ServiceInvoiceRequest,
  type ServiceInvoiceResult,
} from '@na-regua/contracts'
import { InMemoryUsage } from '../usage/fakes.js'
import { describe, expect, it } from 'vitest'
import { isAppError } from '../app-error.js'
import type { ExecutionContext } from '../context.js'
import { InMemoryAuditTrail } from '../audit/fakes.js'
import type {
  EmpresaParaNfse,
  ItemDaVendaParaNfse,
  NfseGuardada,
  ServiceInvoiceCheck,
  ServiceInvoiceRepository,
  VendaParaNfse,
} from '../ports/service-invoice.js'
import {
  CONSULTAS_MAXIMAS,
  cancelSaleServiceInvoice,
  checkServiceInvoiceJob,
  diaDeCompetencia,
  esperaDaConsulta,
  getSaleServiceInvoice,
  issueServiceInvoiceJob,
  montarServico,
  opcaoDoSimples,
  requestServiceInvoice,
} from './service-invoice.js'

const AGORA = new Date('2026-11-20T23:30:00.000Z')
const EMPRESA = 'empresa-1'

const contexto = (over: Partial<ExecutionContext> = {}): ExecutionContext => ({
  companyId: EMPRESA,
  userId: 'usuario-1',
  role: 'owner',
  channel: 'app',
  requestId: 'req-1',
  now: AGORA,
  ...over,
})

const VENDA: VendaParaNfse = {
  saleId: 'venda-1',
  soldAt: AGORA,
  discountCents: 1_000,
  returnedAmountCents: 0,
  items: [
    {
      description: 'Corte',
      quantity: 1,
      returnedQuantity: 0,
      unitPriceCents: 5_000,
      nbsCode: '101011000',
    },
    {
      description: 'Barba',
      quantity: 1,
      returnedQuantity: 0,
      unitPriceCents: 3_000,
      nbsCode: '101012000',
    },
    {
      description: 'Pomada',
      quantity: 1,
      returnedQuantity: 0,
      unitPriceCents: 2_000,
      nbsCode: null,
    },
  ],
  customer: { document: '529.982.247-25', name: 'Maria Cliente', email: 'maria@teste.local' },
}

const EMPRESA_OK: EmpresaParaNfse = {
  cnpj: '12345678000195',
  municipalRegistration: '12345',
  city: 'Curitiba',
  state: 'PR',
  cityIbgeCode: null,
  taxRegime: 'simples_nacional',
  nationalServiceCode: '060101',
  issRatePercent: 2.5,
}

/** A guarda em memoria, com as mesmas regras do repositorio de verdade. */
/** `null` = venda que nao existe (o padrao do parametro trataria `undefined` como ausente). */
function guarda(venda: VendaParaNfse | null = VENDA, empresa: EmpresaParaNfse = EMPRESA_OK) {
  let vendaAtual = venda
  const notas = new Map<string, NfseGuardada>()
  const codigos: string[] = []
  let empresaAtual = empresa

  const repo: ServiceInvoiceRepository = {
    saleForNfse: async () => vendaAtual ?? undefined,
    companyForNfse: async () => empresaAtual,
    saveCityCode: async (_c, codigo) => {
      codigos.push(codigo)
      empresaAtual = { ...empresaAtual, cityIbgeCode: codigo }
    },
    find: async (_c, saleId) => notas.get(saleId),
    open: async (_c, saleId, p) => {
      const atual = notas.get(saleId)
      if (atual !== undefined && atual.status !== 'rejected') return 'already-open'
      notas.set(saleId, {
        environment: 'homologacao',
        status: 'processing',
        amountCents: p.amountCents,
        discountCents: p.discountCents,
        description: p.description,
        number: null,
        accessKey: null,
        verificationCode: null,
        danfseUrl: null,
        publicUrl: null,
        rejection: null,
        requestedAt: p.requestedAt.toISOString(),
        isWithdrawn: false,
        issuedAt: null,
        cancelledAt: null,
        lastCheckedAt: null,
        checks: 0,
      })
      return 'opened'
    },
    markSent: async (_c, saleId, requestedAt, { amountCents, discountCents, description }) => {
      const atual = notas.get(saleId)
      const canSend =
        atual?.status === 'processing' &&
        !atual.isWithdrawn &&
        Date.parse(atual.requestedAt) === Date.parse(requestedAt)
      if (canSend) notas.set(saleId, { ...atual, amountCents, discountCents, description })
      return canSend
    },
    withdraw: async (_c, saleId) => {
      const atual = notas.get(saleId)
      if (atual?.status !== 'processing') return undefined
      notas.set(saleId, { ...atual, isWithdrawn: true })
      return { lastSentAt: atual.requestedAt }
    },
    closeNotSent: async (_c, saleId, rejection) => {
      const atual = notas.get(saleId)
      if (atual?.status !== 'processing') return false
      notas.set(saleId, { ...atual, status: 'rejected', rejection })
      return true
    },
    record: async (_c, saleId, r, em) => {
      const atual = notas.get(saleId)!
      if (atual.status !== 'processing') return false
      const base = { ...atual, lastCheckedAt: em.toISOString(), checks: atual.checks + 1 }
      if (r.status === 'authorized') {
        notas.set(saleId, {
          ...base,
          status: 'authorized',
          number: r.number,
          accessKey: r.accessKey ?? null,
          danfseUrl: r.danfseUrl,
          issuedAt: r.issuedAt,
          rejection: null,
        })
      } else if (r.status === 'rejected') {
        notas.set(saleId, { ...base, status: 'rejected', rejection: r.rejection })
      } else if (r.status === 'cancelled') {
        notas.set(saleId, { ...base, status: 'cancelled' })
      } else {
        notas.set(saleId, base)
      }
      return true
    },
    markCancelled: async (_c, saleId, _motivo, em) => {
      notas.set(saleId, {
        ...notas.get(saleId)!,
        status: 'cancelled',
        cancelledAt: em.toISOString(),
      })
    },
  }
  return { repo, notas, codigos, vender: (nova: VendaParaNfse) => void (vendaAtual = nova) }
}

function fila() {
  const envios: ServiceInvoiceRequest[] = []
  const consultas: { check: ServiceInvoiceCheck; delayMs: number }[] = []
  return {
    envios,
    consultas,
    queue: {
      enqueueIssue: async (r: ServiceInvoiceRequest) => void envios.push(r),
      enqueueCheck: async (check: ServiceInvoiceCheck, delayMs: number) =>
        void consultas.push({ check, delayMs }),
    },
  }
}

/** `null` = cidade que o IBGE nao conhece. */
const cidades = (codigo: string | null = '4106902') => ({
  procuradas: [] as string[],
  async codigoIbge(uf: string, cidade: string) {
    this.procuradas.push(`${cidade}/${uf}`)
    return codigo ?? undefined
  },
})

const AUTORIZADA: ServiceInvoiceResult = {
  status: 'authorized',
  number: '74798',
  accessKey: '4'.repeat(50),
  danfseUrl: 'https://nfse.invalid/x.pdf',
  xmlPath: '/x.xml',
  issuedAt: '2026-11-20T20:31:00-03:00',
}

async function pegaErro(fn: () => Promise<unknown>) {
  try {
    await fn()
    return undefined
  } catch (e) {
    return e
  }
}

describe('montar o servico da nota — NR-241', () => {
  it('soma so os servicos, leva a parte deles no desconto e o NBS do maior', () => {
    expect(montarServico(VENDA)).toEqual({
      amountCents: 8_000,
      /* R$ 10 de desconto em R$ 100: R$ 8 cabem aos R$ 80 de servico. */
      discountCents: 800,
      description: '1x Corte; 1x Barba',
      nbsCode: '101011000',
    })
  })

  it('regime do cadastro para a opcao do Simples', () => {
    expect(opcaoDoSimples('mei')).toBe('mei')
    expect(opcaoDoSimples('simples_nacional')).toBe('me_epp')
    expect(opcaoDoSimples('lucro_presumido')).toBe('not_optant')
  })

  it('competencia no dia de Brasilia, e nao no de UTC', () => {
    /* 23h30 UTC de 20/11 e 20h30 de 20/11 em Brasilia; 02h UTC de 21/11 ainda e 20/11. */
    expect(diaDeCompetencia(AGORA)).toBe('2026-11-20')
    expect(diaDeCompetencia(new Date('2026-11-21T02:00:00Z'))).toBe('2026-11-20')
  })

  it('espera entre consultas dobra e para em 15 minutos', () => {
    expect(esperaDaConsulta(0)).toBe(15_000)
    expect(esperaDaConsulta(1)).toBe(30_000)
    expect(esperaDaConsulta(10)).toBe(15 * 60_000)
  })
})

describe('pedir a NFS-e — NR-241', () => {
  it('grava "processando", acha e guarda o codigo IBGE e enfileira o pedido', async () => {
    const g = guarda()
    const f = fila()
    const c = cidades()

    const r = await requestServiceInvoice({ nfse: g.repo, queue: f.queue, cities: c }, contexto(), {
      saleId: 'venda-1',
    })

    expect(r.status).toBe('processing')
    expect(c.procuradas).toEqual(['Curitiba/PR'])
    expect(g.codigos).toEqual(['4106902'])
    expect(f.envios).toHaveLength(1)
    expect(f.envios[0]).toMatchObject({
      saleId: 'venda-1',
      provider: { cnpj: '12345678000195', cityIbgeCode: '4106902', simplesNacional: 'me_epp' },
      service: {
        nationalServiceCode: '060101',
        nbsCode: '101011000',
        amountCents: 8_000,
        discountCents: 800,
        issRatePercent: 2.5,
      },
      recipient: { document: '52998224725', name: 'Maria Cliente' },
      competenceDate: '2026-11-20',
    })
  })

  it('segundo pedido devolve a nota que ja esta processando, sem enviar de novo', async () => {
    const g = guarda()
    const f = fila()
    const deps = { nfse: g.repo, queue: f.queue, cities: cidades() }
    await requestServiceInvoice(deps, contexto(), { saleId: 'venda-1' })
    const r = await requestServiceInvoice(deps, contexto(), { saleId: 'venda-1' })
    expect(r.status).toBe('processing')
    expect(f.envios).toHaveLength(1)
  })

  it('rejeitada e pedida de novo: e a correcao do lojista', async () => {
    const g = guarda()
    const f = fila()
    const deps = { nfse: g.repo, queue: f.queue, cities: cidades() }
    await requestServiceInvoice(deps, contexto(), { saleId: 'venda-1' })
    await g.repo.record(
      EMPRESA,
      'venda-1',
      { status: 'rejected', rejection: { code: 'E1', message: 'x' } },
      AGORA,
    )

    const r = await requestServiceInvoice(deps, contexto(), { saleId: 'venda-1' })
    expect(r.status).toBe('processing')
    expect(r.rejection).toBeNull()
    expect(f.envios).toHaveLength(2)
  })

  it('cancelada nao vira segunda NFS-e', async () => {
    const g = guarda()
    const deps = { nfse: g.repo, queue: fila().queue, cities: cidades() }
    await requestServiceInvoice(deps, contexto(), { saleId: 'venda-1' })
    await g.repo.markCancelled(EMPRESA, 'venda-1', 'x', AGORA)
    const erro = await pegaErro(() =>
      requestServiceInvoice(deps, contexto(), { saleId: 'venda-1' }),
    )
    expect(isAppError(erro) && erro.code).toBe('CONFLICT')
  })

  it('venda sem servico diz o que e servico e manda para a NFC-e', async () => {
    const g = guarda({ ...VENDA, items: [VENDA.items[2]!] })
    const f = fila()
    const erro = await pegaErro(() =>
      requestServiceInvoice({ nfse: g.repo, queue: f.queue, cities: cidades() }, contexto(), {
        saleId: 'venda-1',
      }),
    )
    expect(isAppError(erro) && erro.message).toMatch(/NBS/)
    expect(f.envios).toHaveLength(0)
  })

  it('loja sem Codigo de Tributacao Nacional diz onde informar', async () => {
    const g = guarda(VENDA, { ...EMPRESA_OK, nationalServiceCode: null })
    const erro = await pegaErro(() =>
      requestServiceInvoice({ nfse: g.repo, queue: fila().queue, cities: cidades() }, contexto(), {
        saleId: 'venda-1',
      }),
    )
    expect(isAppError(erro) && erro.message).toMatch(/Código de Tributação Nacional em Empresa/)
    /* A tela mostra a frase do campo: e ela que tem de dizer onde — TRI-044. */
    expect(isAppError(erro) && erro.fields[0]?.message).toMatch(/em Empresa, nos dados fiscais/)
  })

  it('cidade que o IBGE nao conhece pede para conferir o endereco', async () => {
    const g = guarda()
    const erro = await pegaErro(() =>
      requestServiceInvoice(
        { nfse: g.repo, queue: fila().queue, cities: cidades(null) },
        contexto(),
        { saleId: 'venda-1' },
      ),
    )
    expect(isAppError(erro) && erro.message).toMatch(/Curitiba\/PR/)
  })

  it('consulta do IBGE fora do ar vira "tente de novo", e nada e gravado', async () => {
    const g = guarda()
    const erro = await pegaErro(() =>
      requestServiceInvoice(
        {
          nfse: g.repo,
          queue: fila().queue,
          cities: {
            codigoIbge: async () => {
              throw new ErroDeIntegracao('fora', {
                provedor: 'brasilapi',
                operacao: 'GET',
                status: 503,
              })
            },
          },
        },
        contexto(),
        { saleId: 'venda-1' },
      ),
    )
    expect(isAppError(erro) && erro.message).toMatch(/Tente de novo/)
    expect(g.notas.size).toBe(0)
  })

  it('codigo IBGE ja guardado nao e procurado de novo; tomador sem documento nao vai', async () => {
    const g = guarda(
      { ...VENDA, customer: { name: 'Sem CPF' } },
      { ...EMPRESA_OK, cityIbgeCode: '4106902' },
    )
    const f = fila()
    const c = cidades()
    await requestServiceInvoice({ nfse: g.repo, queue: f.queue, cities: c }, contexto(), {
      saleId: 'venda-1',
    })
    expect(c.procuradas).toEqual([])
    expect(f.envios[0]).not.toHaveProperty('recipient')
  })

  it('venda de outra empresa responde como inexistente', async () => {
    const g = guarda(null)
    const erro = await pegaErro(() =>
      requestServiceInvoice({ nfse: g.repo, queue: fila().queue, cities: cidades() }, contexto(), {
        saleId: 'venda-x',
      }),
    )
    expect(isAppError(erro) && erro.code).toBe('NOT_FOUND')
  })
})

describe('worker: enviar e consultar de novo — NR-241', () => {
  async function pedida() {
    const g = guarda()
    const f = fila()
    await requestServiceInvoice({ nfse: g.repo, queue: f.queue, cities: cidades() }, contexto(), {
      saleId: 'venda-1',
    })
    return { g, f, pedido: f.envios[0]! }
  }

  it('enviada e processando: grava e agenda a primeira consulta em 15 s', async () => {
    const { g, f, pedido } = await pedida()
    await issueServiceInvoiceJob(
      {
        nfse: g.repo,
        issuer: { issue: async () => ({ status: 'processing' }), consult: async () => undefined },
        queue: f.queue,
        now: () => AGORA,
      },
      pedido,
    )
    expect(f.consultas).toEqual([
      {
        check: { companyId: EMPRESA, saleId: 'venda-1', checks: 0, requestedBy: 'usuario-1' },
        delayMs: 15_000,
      },
    ])
    expect(g.notas.get('venda-1')?.checks).toBe(1)
  })

  /*
   * O job e uma copia de quando a nota foi pedida, e a devolucao pode ter entrado entre a
   * leitura da venda e a gravacao do pedido — TRI-094.
   */
  describe('devolvida em parte depois de pedida', () => {
    const [CORTE, BARBA, POMADA] = VENDA.items as [
      ItemDaVendaParaNfse,
      ItemDaVendaParaNfse,
      ItemDaVendaParaNfse,
    ]
    const back = (item: ItemDaVendaParaNfse) => ({ ...item, returnedQuantity: item.quantity })

    async function sendAfterReturn(
      sale: Partial<VendaParaNfse>,
      consult: () => Promise<ServiceInvoiceResult | undefined> = async () => undefined,
    ) {
      const { g, f, pedido } = await pedida()
      g.vender({ ...VENDA, ...sale })
      const sent: ServiceInvoiceRequest[] = []
      const outcome = await issueServiceInvoiceJob(
        {
          nfse: g.repo,
          issuer: { issue: async (r) => (sent.push(r), { status: 'processing' }), consult },
          queue: f.queue,
          now: () => AGORA,
        },
        pedido,
      )
      return { sent, outcome, saved: g.notas.get('venda-1')!, pedido }
    }

    it('envia e grava so o que ficou, com o resto do pedido intacto', async () => {
      const { sent, saved, pedido } = await sendAfterReturn({
        items: [CORTE, back(BARBA), POMADA],
        returnedAmountCents: 3_000,
      })
      const left = { amountCents: 5_000, discountCents: 500, description: '1x Corte' }
      expect(sent).toEqual([{ ...pedido, service: { ...pedido.service, ...left } }])
      expect(saved).toMatchObject({ status: 'processing', ...left })
    })

    it('sem servico para emitir: o pedido termina com o motivo, e nada e enviado', async () => {
      const { sent, outcome, saved } = await sendAfterReturn({
        items: [back(CORTE), back(BARBA), POMADA],
        returnedAmountCents: 8_000,
      })
      expect(sent).toEqual([])
      expect(outcome).toMatchObject({ status: 'rejected' })
      expect(saved.rejection?.message).toMatch(/todos devolvidos/)
    })

    it('sem servico, mas um envio anterior chegou ao emissor: vale o que ele diz', async () => {
      const { outcome, saved } = await sendAfterReturn(
        { items: [back(CORTE), back(BARBA), POMADA], returnedAmountCents: 8_000 },
        async () => AUTORIZADA,
      )
      expect(outcome).toEqual(AUTORIZADA)
      expect(saved.status).toBe('authorized')
    })
  })

  /*
   * O pedido que nao vale mais — NR-264. Enviar qualquer um dos tres criaria
   * uma nota que ninguem pediu.
   */
  describe('nao envia o pedido que nao esta mais de pe', () => {
    async function enviarDepoisDe(
      mudar: (g: ReturnType<typeof guarda>, pedido: ServiceInvoiceRequest) => void,
    ) {
      const { g, f, pedido } = await pedida()
      mudar(g, pedido)
      let enviou = 0
      const r = await issueServiceInvoiceJob(
        {
          nfse: g.repo,
          issuer: {
            issue: async () => {
              enviou += 1
              return AUTORIZADA
            },
            consult: async () => undefined,
          },
          queue: f.queue,
          now: () => AGORA,
        },
        pedido,
      )
      return { r, enviou, nota: g.notas.get('venda-1') }
    }

    it('de homologacao, na fila quando o ambiente virou: a guarda nao o ve', async () => {
      const { r, enviou, nota } = await enviarDepoisDe((g) => g.notas.delete('venda-1'))
      expect(r).toBe('nada-a-fazer')
      expect(enviou).toBe(0)
      expect(nota).toBeUndefined()
    })

    it('de antes da correcao: ja ha outro pedido, com outro instante', async () => {
      const { r, enviou } = await enviarDepoisDe((g) => {
        g.notas.set('venda-1', {
          ...g.notas.get('venda-1')!,
          requestedAt: '2026-11-20T23:45:00.000Z',
        })
      })
      expect(r).toBe('nada-a-fazer')
      expect(enviou).toBe(0)
    })

    it('ja resolvido: o job repetido nao envia de novo', async () => {
      const { r, enviou, nota } = await enviarDepoisDe((g) => {
        g.notas.set('venda-1', { ...g.notas.get('venda-1')!, status: 'authorized' })
      })
      expect(r).toBe('nada-a-fazer')
      expect(enviou).toBe(0)
      expect(nota?.status).toBe('authorized')
    })
  })

  it('consulta que autoriza grava a nota e para de consultar', async () => {
    const { g, f } = await pedida()
    const r = await checkServiceInvoiceJob(
      {
        nfse: g.repo,
        issuer: { issue: async () => AUTORIZADA, consult: async () => AUTORIZADA },
        queue: f.queue,
        now: () => AGORA,
      },
      { companyId: EMPRESA, saleId: 'venda-1', checks: 0 },
    )
    expect(r).toMatchObject({ status: 'authorized' })
    expect(g.notas.get('venda-1')).toMatchObject({ status: 'authorized', number: '74798' })
    expect(f.consultas).toHaveLength(0)
  })

  it('segue processando: agenda a proxima com espera maior, ate o teto', async () => {
    const { g, f } = await pedida()
    const deps = {
      nfse: g.repo,
      issuer: { issue: async () => AUTORIZADA, consult: async () => undefined },
      queue: f.queue,
      now: () => AGORA,
    }
    await checkServiceInvoiceJob(deps, { companyId: EMPRESA, saleId: 'venda-1', checks: 2 })
    expect(f.consultas.at(-1)).toEqual({
      check: { companyId: EMPRESA, saleId: 'venda-1', checks: 3 },
      delayMs: esperaDaConsulta(3),
    })

    await checkServiceInvoiceJob(deps, {
      companyId: EMPRESA,
      saleId: 'venda-1',
      checks: CONSULTAS_MAXIMAS - 1,
    })
    expect(f.consultas).toHaveLength(1)
  })

  it('nota que ja saiu de "processando" nao e consultada', async () => {
    const { g, f } = await pedida()
    await g.repo.record(EMPRESA, 'venda-1', AUTORIZADA, AGORA)
    let consultou = false
    const r = await checkServiceInvoiceJob(
      {
        nfse: g.repo,
        issuer: {
          issue: async () => AUTORIZADA,
          consult: async () => {
            consultou = true
            return AUTORIZADA
          },
        },
        queue: f.queue,
        now: () => AGORA,
      },
      { companyId: EMPRESA, saleId: 'venda-1', checks: 0 },
    )
    expect(r).toBe('nada-a-fazer')
    expect(consultou).toBe(false)
  })

  it('consulta avulsa do aviso da Focus grava, mas nao agenda outra — NR-245', async () => {
    const { g, f } = await pedida()
    const deps = {
      nfse: g.repo,
      issuer: { issue: async () => AUTORIZADA, consult: async () => undefined },
      queue: f.queue,
      now: () => AGORA,
    }
    const r = await checkServiceInvoiceJob(deps, {
      companyId: EMPRESA,
      saleId: 'venda-1',
      checks: 0,
      oneOff: true,
    })
    expect(r).toMatchObject({ status: 'processing' })
    expect(f.consultas).toHaveLength(0)
    expect(g.notas.get('venda-1')?.checks).toBe(1)

    const autorizou = await checkServiceInvoiceJob(
      { ...deps, issuer: { issue: async () => AUTORIZADA, consult: async () => AUTORIZADA } },
      { companyId: EMPRESA, saleId: 'venda-1', checks: 1, oneOff: true },
    )
    expect(autorizou).toMatchObject({ status: 'authorized' })
    expect(g.notas.get('venda-1')).toMatchObject({ status: 'authorized', number: '74798' })
  })
})

/* A fila, o aviso da Focus e a tela perguntam pela mesma nota — NR-413. */
describe('o que a NFS-e conta como uso, uma vez so', () => {
  const RECUSADA: ServiceInvoiceResult = {
    status: 'rejected',
    rejection: { code: 'E1', message: 'x' },
  }

  function loja() {
    const usage = new InMemoryUsage()
    const g = guarda()
    const f = fila()
    const pedir = () =>
      requestServiceInvoice(
        { nfse: g.repo, queue: f.queue, cities: cidades(), usage },
        contexto(),
        { saleId: 'venda-1' },
      )
    const job = (resposta: ServiceInvoiceResult) => ({
      nfse: g.repo,
      issuer: { issue: async () => resposta, consult: async () => resposta },
      queue: f.queue,
      now: () => new Date(AGORA.getTime() + 60_000),
      usage,
    })
    return { usage, f, pedir, job }
  }

  it('pedida, recusada, corrigida e autorizada; o clique repetido nao conta', async () => {
    const { usage, f, pedir, job } = loja()
    await pedir()
    await pedir()
    await issueServiceInvoiceJob(job(RECUSADA), f.envios[0]!)
    await pedir()
    await issueServiceInvoiceJob(job(AUTORIZADA), f.envios[1]!)

    expect(await usage.names()).toEqual([
      'invoice_requested',
      'invoice_rejected',
      'invoice_corrected',
      'invoice_authorized',
    ])
  })

  it('tres caminhos descobrem a mesma autorizacao: so um conta', async () => {
    const { usage, f, pedir, job } = loja()
    await pedir()
    await issueServiceInvoiceJob(job({ status: 'processing' }), f.envios[0]!)
    const deps = job(AUTORIZADA)
    const daFila = f.consultas[0]!.check

    await Promise.all([
      checkServiceInvoiceJob(deps, daFila),
      checkServiceInvoiceJob(deps, {
        companyId: EMPRESA,
        saleId: 'venda-1',
        checks: 0,
        oneOff: true,
      }),
      getSaleServiceInvoice(deps, contexto({ now: deps.now() }), { saleId: 'venda-1' }),
    ])

    const names = await usage.names()
    expect(names.filter((name) => name === 'invoice_authorized')).toHaveLength(1)
  })

  it('o desfecho leva quem pediu e a hora do pedido: e assim que o Super Admin nao conta', async () => {
    const conferidos: { userId: string | null; at: Date }[] = []
    const usage = new InMemoryUsage(async ({ userId }, at) => {
      conferidos.push({ userId, at })
      return true
    })
    const { f, pedir, job } = loja()
    await pedir()
    await issueServiceInvoiceJob({ ...job(AUTORIZADA), usage }, f.envios[0]!)

    await usage.events()
    expect(conferidos).toEqual([{ userId: 'usuario-1', at: AGORA }])
  })
})

describe('a tela e o cancelamento — NR-241', () => {
  async function processando() {
    const g = guarda()
    await requestServiceInvoice(
      { nfse: g.repo, queue: fila().queue, cities: cidades() },
      contexto(),
      {
        saleId: 'venda-1',
      },
    )
    return g
  }

  it('processando: a visita consulta o provedor, mas nao mais que a cada 20 s', async () => {
    const g = await processando()
    let consultas = 0
    const issuer = {
      consult: async () => {
        consultas += 1
        return { status: 'processing' } as const
      },
    }
    await getSaleServiceInvoice({ nfse: g.repo, issuer }, contexto(), { saleId: 'venda-1' })
    await getSaleServiceInvoice(
      { nfse: g.repo, issuer },
      contexto({ now: new Date(AGORA.getTime() + 5_000) }),
      {
        saleId: 'venda-1',
      },
    )
    expect(consultas).toBe(1)

    const r = await getSaleServiceInvoice(
      { nfse: g.repo, issuer: { consult: async () => AUTORIZADA } },
      contexto({ now: new Date(AGORA.getTime() + 25_000) }),
      { saleId: 'venda-1' },
    )
    expect(r?.status).toBe('authorized')
    expect(r?.danfseUrl).toBe('https://nfse.invalid/x.pdf')
  })

  it('provedor fora do ar nao derruba a tela', async () => {
    const g = await processando()
    const r = await getSaleServiceInvoice(
      {
        nfse: g.repo,
        issuer: {
          consult: async () => {
            throw new ErroDeIntegracao('fora', {
              provedor: 'focusnfe',
              operacao: 'GET',
              status: 503,
            })
          },
        },
      },
      contexto(),
      { saleId: 'venda-1' },
    )
    expect(r?.status).toBe('processing')
  })

  /*
   * O envio que nunca chegou — NR-265. A Focus ficou fora do ar durante as cinco
   * tentativas, e a nota ficava "processando" para sempre: nao dava para pedir
   * outra, nem para estornar a venda.
   */
  it('a Focus nao conhece a nota: espera dez minutos e so entao libera o pedido novo', async () => {
    const g = await processando()
    const f = fila()
    const issuer = { consult: async () => undefined }
    const em = (min: number) => contexto({ now: new Date(AGORA.getTime() + min * 60_000) })

    const cedo = await getSaleServiceInvoice({ nfse: g.repo, issuer }, em(9), {
      saleId: 'venda-1',
    })
    expect(cedo?.status).toBe('processing')

    const tarde = await getSaleServiceInvoice({ nfse: g.repo, issuer }, em(11), {
      saleId: 'venda-1',
    })
    expect(tarde).toMatchObject({ status: 'rejected' })
    expect(tarde?.rejection?.message).toMatch(/Nada foi emitido/)

    const nova = await requestServiceInvoice(
      { nfse: g.repo, queue: f.queue, cities: cidades() },
      em(12),
      { saleId: 'venda-1' },
    )
    expect(nova.status).toBe('processing')
    expect(f.envios).toHaveLength(1)
  })

  it('loja sem emissao liberada le o motivo, e nenhuma NFS-e e aberta — NR-265', async () => {
    const g = guarda()
    const f = fila()
    const erro = await pegaErro(() =>
      requestServiceInvoice(
        {
          nfse: g.repo,
          queue: f.queue,
          cities: cidades(),
          readiness: { blockedBecause: async () => 'Falta o certificado digital.' },
        },
        contexto(),
        { saleId: 'venda-1' },
      ),
    )
    expect(isAppError(erro) && erro.message).toBe('Falta o certificado digital.')
    expect(g.notas.size).toBe(0)
    expect(f.envios).toHaveLength(0)
  })

  it('cancelar com o emissor fora do ar vira uma frase, e a nota segue autorizada', async () => {
    const g = await processando()
    await g.repo.record(EMPRESA, 'venda-1', AUTORIZADA, AGORA)
    const erro = await pegaErro(() =>
      cancelSaleServiceInvoice(
        {
          nfse: g.repo,
          issuer: {
            consult: async () => AUTORIZADA,
            cancel: async () => {
              throw new ErroDeIntegracao('fora', { provedor: 'focusnfe', operacao: 'DELETE' })
            },
          },
          audit: { record: async () => ({}) as never },
        },
        contexto(),
        { saleId: 'venda-1', reason: 'Servico lancado em duplicidade' },
      ),
    )
    expect(isAppError(erro) && erro.message).toMatch(/não respondeu agora/)
    expect(g.notas.get('venda-1')?.status).toBe('authorized')
  })

  it('venda sem NFS-e responde nulo', async () => {
    const g = guarda()
    expect(
      await getSaleServiceInvoice({ nfse: g.repo }, contexto(), { saleId: 'venda-1' }),
    ).toBeNull()
  })

  it('cancela a autorizada e registra na trilha', async () => {
    const g = await processando()
    await g.repo.record(EMPRESA, 'venda-1', AUTORIZADA, AGORA)
    const trilha = new InMemoryAuditTrail()

    const r = await cancelSaleServiceInvoice(
      {
        nfse: g.repo,
        issuer: {
          cancel: async () => ({ status: 'cancelled' }),
          consult: async () => {
            throw new Error('nao devia consultar: o cancelamento respondeu')
          },
        },
        audit: trilha,
      },
      contexto(),
      { saleId: 'venda-1', reason: 'Servico lancado em duplicidade' },
    )

    expect(r.status).toBe('cancelled')
    expect(trilha.daEmpresa(EMPRESA)[0]).toMatchObject({
      entity: 'Sale',
      entityId: 'venda-1',
      after: { serviceInvoice: 'cancelled' },
    })
  })

  it('processando nao cancela; recusa do Ambiente Nacional vira erro com o motivo', async () => {
    const g = await processando()
    const deps = (
      cancel: () => Promise<
        | { status: 'rejected'; rejection: { code: string; message: string } }
        | { status: 'cancelled' }
      >,
    ) => ({
      nfse: g.repo,
      issuer: { cancel, consult: async () => AUTORIZADA },
      audit: new InMemoryAuditTrail(),
    })
    const cedo = await pegaErro(() =>
      cancelSaleServiceInvoice(
        deps(async () => ({ status: 'cancelled' })),
        contexto(),
        {
          saleId: 'venda-1',
          reason: 'Motivo com mais de quinze',
        },
      ),
    )
    expect(isAppError(cedo) && cedo.code).toBe('CONFLICT')

    await g.repo.record(EMPRESA, 'venda-1', AUTORIZADA, AGORA)
    const recusa = await pegaErro(() =>
      cancelSaleServiceInvoice(
        deps(async () => ({
          status: 'rejected',
          rejection: { code: 'E1', message: 'Prazo encerrado.' },
        })),
        contexto(),
        { saleId: 'venda-1', reason: 'Motivo com mais de quinze' },
      ),
    )
    expect(isAppError(recusa) && recusa.message).toBe('Prazo encerrado.')
    expect(g.notas.get('venda-1')?.status).toBe('authorized')
  })

  it.each([
    [
      'a resposta se perdeu',
      async (): Promise<never> => {
        throw new ErroDeIntegracao('fetch failed', { provedor: 'focusnfe', operacao: 'DELETE' })
      },
    ],
    [
      'o provedor recusou porque ela já está cancelada',
      async () => ({
        status: 'rejected' as const,
        rejection: { code: 'E9', message: 'Nota já cancelada.' },
      }),
    ],
  ])('%s, mas a nota está cancelada lá: fica cancelada aqui — NR-441', async (_case, cancel) => {
    const g = await processando()
    await g.repo.record(EMPRESA, 'venda-1', AUTORIZADA, AGORA)
    const trail = new InMemoryAuditTrail()

    const r = await cancelSaleServiceInvoice(
      {
        nfse: g.repo,
        issuer: {
          cancel,
          consult: async () => ({ status: 'cancelled', cancellationXmlPath: '/arquivos/ev.xml' }),
        },
        audit: trail,
      },
      contexto(),
      { saleId: 'venda-1', reason: 'Servico lancado em duplicidade' },
    )

    expect(r.status).toBe('cancelled')
    expect(trail.daEmpresa(EMPRESA)).toHaveLength(1)
  })
})
