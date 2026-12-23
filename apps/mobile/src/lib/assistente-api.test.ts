import { describe, expect, it, vi } from 'vitest'

/* As fontes reais nao sao usadas aqui; o mock so corta a corrente de imports
   ate o armazenamento do aparelho. */
vi.mock('./api', () => ({ chamarApi: vi.fn() }))
vi.mock('@react-native-async-storage/async-storage', () => ({ default: {} }))
import {
  ACAO_RESPONDER,
  CONTEXTO_VAZIO,
  ENVIAR_AO_AGENTE,
  enviarMensagem,
  linhasDaTabela,
  RESPOSTA_NAO,
  RESPOSTA_SIM,
  FALHA_DO_AGENTE,
  blocosVisiveis,
  propostaNaTela,
  responderProposta,
  respostaDoAgente,
  responder,
  resumoDasCompras,
  type FontesDoAssistente,
  type Mensagem,
  type TurnoDoAgente,
  type EnviarAoAgente,
} from './assistente-api'
import { chamarApi } from './api'

/**
 * As perguntas prontas respondem com os dados da LOJA.
 *
 * O QA perguntou "ranking dos clientes" e recebeu clientes de `mock-data` que
 * nao existiam. Aqui as fontes sao falsas e conhecidas: a resposta tem de
 * repetir exatamente elas — e nada alem delas.
 */

/* Os mesmos casos do web (`apps/web/src/lib/assistente-api.test.ts`): o app
   e o computador tem de responder igual — NR-178. */
const HOJE = '2026-10-01'

const falhar = async () => ({ ok: false as const, erro: 'nao usado neste teste' })

const fontes = (sobrescreve: Partial<FontesDoAssistente>): FontesDoAssistente => ({
  historico: falhar,
  faturamento: falhar,
  rankingDeClientes: falhar,
  rankingDeProdutos: falhar,
  catalogo: falhar,
  contasAPagar: falhar,
  contasAReceber: falhar,
  dre: falhar,
  plano: falhar,
  clientes: falhar,
  comprasDoCliente: falhar,
  pendenciasDoCliente: falhar,
  reposicao: falhar,
  ...sobrescreve,
})

/* Intl separa o simbolo com espaco nao quebravel. */
const texto = (r: unknown) => JSON.stringify(r).replace(/\\u00a0|\u00a0/g, ' ')

describe('assistente com os dados da loja', () => {
  it('"quanto vendi hoje" usa o historico e os meses reais', async () => {
    const r = await responder(
      'Quanto vendi hoje',
      CONTEXTO_VAZIO,
      fontes({
        historico: async (de, ate) => {
          expect([de, ate]).toEqual([HOJE, HOJE])
          return {
            ok: true,
            dados: {
              vendas: [],
              resumo: {
                quantidade: 10,
                faturamento: 1130.93,
                liquido: 1000,
                descontos: 30.93,
                tarifas: 70,
                impostos: 30,
                ticketMedio: 113.09,
              },
            },
          }
        },
        faturamento: async () => ({
          ok: true,
          dados: {
            from: '2026-08-01',
            to: '2026-10-31',
            totalNetCents: 103170,
            months: [
              {
                month: '2026-10',
                grossCents: 0,
                discountsCents: 0,
                netCents: 103170,
                salesCount: 10,
                averageTicketCents: null,
              },
            ],
          },
        }),
      }),
      HOJE,
    )

    expect(r.texto).toContain('1.130,93')
    expect(r.texto).toContain('10 vendas')
    /* Achado do QA: a venda liquida e a do DRE (bruto - desconto), e cada
       parcela que sai depois dela aparece com o valor. */
    expect(r.texto).toMatch(/30,93 de desconto, a venda líquida foi R\$\s1\.100,00/)
    expect(r.texto).toMatch(/R\$\s70,00 de taxa de cartão e R\$\s30,00 de imposto/)
    expect(r.texto).toMatch(/ficam R\$\s1\.000,00/)
    expect(texto(r)).toContain('Venda líquida hoje')
    expect(texto(r)).toContain('Fica para a loja')
    expect(texto(r)).toContain('out/2026')
    /* A tabela fixa de antes ("Agosto R$ 64.200") nao pode voltar. */
    expect(texto(r)).not.toContain('64.200')
  })

  it('"ranking dos clientes" lista quem a api devolveu', async () => {
    const r = await responder(
      'Ranking dos clientes',
      CONTEXTO_VAZIO,
      fontes({
        rankingDeClientes: async () => ({
          ok: true,
          dados: {
            from: '2026-07-04',
            to: HOJE,
            unidentifiedCents: 0,
            customers: [
              {
                customerId: 'c1',
                customerName: 'QA Gisele Torres',
                netCents: 78678,
                salesCount: 1,
                lastSaleOn: HOJE,
              },
            ],
          },
        }),
      }),
      HOJE,
    )

    expect(texto(r)).toContain('QA Gisele Torres')
    expect(texto(r)).toContain('786,78')
    expect(texto(r)).not.toContain('Padaria Sol')
  })

  it('"o que ha para pagar hoje" separa hoje e atrasadas das contas reais', async () => {
    const conta = (id: string, dueDate: string, amountCents: number) => ({
      supplier: `Fornecedor ${id}`,
      description: 'Conta',
      amountCents,
      settledAmountCents: 0,
      dueDate,
      status: 'open',
      accountId: null,
    })

    const r = await responder(
      'O que há para pagar hoje',
      CONTEXTO_VAZIO,
      fontes({
        contasAPagar: async () => ({
          ok: true,
          dados: [
            conta('hoje', HOJE, 10000),
            conta('atrasada', '2026-09-20', 5000),
            conta('futura', '2026-10-15', 7000),
          ],
        }),
      }),
      HOJE,
    )

    expect(r.texto.replace(/\s/g, ' ')).toBe('1 conta vencendo hoje, somando R$ 100,00.')
    expect(texto(r)).toContain('Fornecedor atrasada')
    expect(texto(r)).not.toContain('Fornecedor futura')
    expect(texto(r)).not.toContain('Torrefacao')
  })
})

describe('cliente citado na pergunta', () => {
  /* "está" com acento nao fechava o nome: a busca recebia "Ana Souza está". */
  it('acha o nome antes de "está devendo"', async () => {
    let termo = ''
    await responder(
      'O que o cliente Ana Souza está devendo',
      CONTEXTO_VAZIO,
      fontes({
        clientes: async (o) => {
          termo = o.termo ?? ''
          return { ok: true, dados: [] }
        },
      }),
      HOJE,
    )

    expect(termo).toBe('Ana Souza')
  })

  it('a divida sai com data em dd/mm/aaaa', async () => {
    const r = await responder(
      'O que o cliente Ana Souza está devendo',
      CONTEXTO_VAZIO,
      fontes({
        clientes: async () => ({
          ok: true,
          dados: [
            {
              id: 'c1',
              nome: 'Ana Souza',
              documento: null,
              celular: null,
              saldoFiado: 16.98,
              ultimaCompra: HOJE,
              faltando: [],
            },
          ],
        }),
        pendenciasDoCliente: async () => ({
          ok: true,
          dados: [
            {
              id: 'p1',
              referente: 'Fiado',
              vencimento: '2026-10-02',
              valor: 16.98,
              status: 'aberto',
              ultimaCobranca: null,
            },
          ],
        }),
      }),
      HOJE,
    )

    expect(texto(r)).toContain('vence 02/10/2026')
  })
})

describe('acoes apontam telas do app', () => {
  it('baixa leva a contas a receber do app, nao a rota do web', async () => {
    const r = await responder('Baixe as contas a receber', CONTEXTO_VAZIO, fontes({}), HOJE)
    expect(r.blocos).toEqual([
      { tipo: 'confirmacao', pergunta: 'Abrir contas a receber?', acao: '/contas-a-receber' },
    ])
  })

  it('vendas estornadas usam o status do app', async () => {
    const r = await responder(
      'Quais vendas foram estornadas',
      CONTEXTO_VAZIO,
      fontes({
        historico: async () => ({
          ok: true,
          dados: {
            resumo: {
              quantidade: 2,
              faturamento: 30,
              liquido: 30,
              descontos: 0,
              tarifas: 0,
              impostos: 0,
              ticketMedio: 15,
            },
            vendas: [
              {
                numero: '7',
                clienteNome: 'Venda sem cliente',
                status: 'estornada',
                devolvidoValor: 0,
                total: 10,
              },
              {
                numero: '8',
                clienteNome: 'Bia',
                status: 'concluida',
                devolvidoValor: 0,
                total: 20,
              },
            ] as never,
          },
        }),
      }),
      HOJE,
    )
    expect(texto(r)).toContain('#7')
    expect(texto(r)).toContain('Estornada')
    expect(texto(r)).not.toContain('#8')
  })
})

describe('cliente cadastrado — achado do QA', () => {
  const cliente = (id: string, nome: string) => ({
    id,
    nome,
    documento: null,
    celular: null,
    email: null,
    saldoFiado: 0,
    ultimaCompra: null,
    totalCompras: 0,
    valorTotal: 0,
    faltando: [],
  })

  /* "funciona desde que a pergunta tenha vindo do cadastro de clientes; no
     assistente nao": sem a palavra "cliente" o nome nao era reconhecido. */
  it.each([
    ['O João Silva está cadastrado?', 'João Silva'],
    ['Maria Souza é cliente?', 'Maria Souza'],
    ['Tem o Pedro cadastrado?', 'Pedro'],
    ['Existe cliente chamado Carla Dias?', 'Carla Dias'],
    ['procure o cliente Ana', 'Ana'],
    ['O cliente Ana Souza está cadastrado?', 'Ana Souza'],
  ])('reconhece o nome em "%s"', async (pergunta, esperado) => {
    let termo = ''
    const r = await responder(
      pergunta,
      CONTEXTO_VAZIO,
      fontes({
        clientes: async (o) => {
          termo = o.termo ?? ''
          return { ok: true, dados: [cliente('c1', esperado)] }
        },
        comprasDoCliente: async () => ({ ok: true, dados: [] }),
      }),
      HOJE,
    )

    expect(termo).toBe(esperado)
    expect(r.contexto.clienteId).toBe('c1')
  })

  it('responde que esta cadastrado', async () => {
    const r = await responder(
      'O João Silva está cadastrado?',
      CONTEXTO_VAZIO,
      fontes({
        clientes: async () => ({ ok: true, dados: [cliente('c1', 'João da Silva')] }),
        comprasDoCliente: async () => ({ ok: true, dados: [] }),
      }),
      HOJE,
    )

    expect(r.texto).toBe('Sim, encontrei João da Silva no cadastro, ainda sem compras.')
  })

  it('com mais de um, lista e pergunta qual — e nao escolhe o primeiro', async () => {
    const r = await responder(
      'A Maria está cadastrada?',
      CONTEXTO_VAZIO,
      fontes({
        clientes: async () => ({
          ok: true,
          dados: [cliente('c1', 'Maria Silva'), cliente('c2', 'Maria Souza')],
        }),
      }),
      HOJE,
    )

    expect(r.intencao).toBe('cliente_varios')
    expect(r.contexto.clienteId).toBeNull()
    expect(texto(r)).toContain('Maria Souza')
  })

  it('nao achou: oferece cadastrar', async () => {
    const r = await responder(
      'O Zeca está cadastrado?',
      CONTEXTO_VAZIO,
      fontes({ clientes: async () => ({ ok: true, dados: [] }) }),
      HOJE,
    )

    expect(r.intencao).toBe('cliente_nao_encontrado')
  })
})

describe('reposicao — media de 6 meses', () => {
  it('lista o que o servidor sugeriu, com o negativo marcado', async () => {
    const r = await responder(
      'Quais produtos precisam de reposição de estoque',
      CONTEXTO_VAZIO,
      fontes({
        reposicao: async () => ({
          ok: true,
          dados: [
            {
              productId: 'p1',
              description: 'Café 500g',
              unitOfMeasure: 'un',
              stock: 2,
              minStock: 0,
              monthlyAverage: 10,
              suggestedQuantity: 8,
              reason: 'vendas' as const,
            },
            {
              productId: 'p2',
              description: 'Açúcar',
              unitOfMeasure: 'kg',
              stock: -3,
              minStock: 0,
              monthlyAverage: 0,
              suggestedQuantity: 3,
              reason: 'negativo' as const,
            },
          ],
        }),
      }),
      HOJE,
    )

    expect(r.intencao).toBe('reposicao')
    expect(texto(r)).toContain('Café 500g')
    expect(texto(r)).toContain('8 un')
    expect(texto(r)).toContain('3 kg (negativo)')
  })
})

describe('resumo das compras do cliente', () => {
  it('fala natural, sem "compra(s)", e nao inventa numero acima da lista', () => {
    expect(resumoDasCompras(0)).toBe('ainda sem compras')
    expect(resumoDasCompras(1)).toBe('com 1 compra')
    expect(resumoDasCompras(7)).toBe('com 7 compras')
    /* A lista do cliente vem com no maximo 20 vendas. */
    expect(resumoDasCompras(20)).toBe('com 20 compras ou mais')
  })
})

/* Os mesmos casos do web — NR-254, NR-281. */
describe('enviarMensagem — o agente primeiro', () => {
  const agenteQue = (turno: TurnoDoAgente) => async () => turno

  it('devolve o texto do agente, e nao mexe no contexto', async () => {
    const r = await enviarMensagem(
      { texto: 'quanto vendi hoje?', propostaNaTela: null },
      CONTEXTO_VAZIO,
      agenteQue({ status: 'respondeu', resposta: { kind: 'answer', text: 'Hoje: R$ 120,00.' } }),
    )
    expect(r).toEqual({
      texto: 'Hoje: R$ 120,00.',
      blocos: [],
      contexto: CONTEXTO_VAZIO,
      intencao: 'agente:answer',
    })
  })

  it('a proposta vira sim e nao, que voltam como mensagem', async () => {
    const r = await enviarMensagem(
      { texto: 'lança 50 de luz', propostaNaTela: null },
      CONTEXTO_VAZIO,
      agenteQue({
        status: 'respondeu',
        resposta: { kind: 'confirmation', text: 'Lanço R$ 50,00 de luz?', confirmationId: 'c1' },
      }),
    )
    expect(r.blocos[0]).toMatchObject({
      tipo: 'confirmacao',
      acao: `${ACAO_RESPONDER}${RESPOSTA_SIM}`,
      acaoRecusar: `${ACAO_RESPONDER}${RESPOSTA_NAO}`,
      confirmationId: 'c1',
    })
  })

  it('falha aparece como falha, e nao vira resposta por palavra-chave', async () => {
    const r = await enviarMensagem(
      { texto: 'quanto vendi hoje?', propostaNaTela: null },
      CONTEXTO_VAZIO,
      agenteQue({ status: 'falhou', erro: 'Limite de mensagens atingido.' }),
      fontes({}),
    )
    expect([r.texto, r.intencao]).toEqual(['Limite de mensagens atingido.', 'agente:falha'])
  })

  it('sem modelo na instalacao, responde por palavra-chave', async () => {
    const r = await enviarMensagem(
      { texto: 'asdfgh', propostaNaTela: null },
      CONTEXTO_VAZIO,
      agenteQue({ status: 'indisponivel' }),
      fontes({}),
    )
    expect(r.intencao).toBe('desconhecida')
  })

  it('so o codigo da api e "sem modelo"; o resto do 503 e nao ter resposta', async () => {
    const responde = (status: number, code = 'X') =>
      vi
        .mocked(chamarApi)
        .mockResolvedValueOnce({ ok: false, status, code, message: 'Deu ruim.', corpo: null })

    responde(503, 'AGENT_NOT_CONFIGURED')
    expect(await ENVIAR_AO_AGENTE('oi', { visibleConfirmationId: null })).toEqual({
      status: 'indisponivel',
    })
    for (const [status, code] of [
      [503, 'UNKNOWN'],
      [500, 'INTERNAL'],
      [0, 'OFFLINE'],
    ] as const) {
      responde(status, code)
      expect(await ENVIAR_AO_AGENTE('oi', { visibleConfirmationId: null })).toMatchObject({
        status: 'sem_resposta',
      })
    }
    responde(429)
    expect(await ENVIAR_AO_AGENTE('oi', { visibleConfirmationId: null })).toEqual({
      status: 'falhou',
      erro: 'Deu ruim.',
    })
    expect(chamarApi).toHaveBeenLastCalledWith('/agent/messages', {
      method: 'POST',
      body: { text: 'oi', visibleConfirmationId: null },
      timeoutMs: 45_000,
    })
    responde(429)
    await ENVIAR_AO_AGENTE(RESPOSTA_SIM, { confirmationId: 'c1' })
    expect(chamarApi).toHaveBeenLastCalledWith('/agent/messages', {
      method: 'POST',
      body: { text: RESPOSTA_SIM, confirmationId: 'c1' },
      timeoutMs: 45_000,
    })
  })
})

describe('a tabela na largura do celular — NR-290', () => {
  /* "Faturamento mes a mes" mostrava so mes e quantidade de vendas: a coluna do
     dinheiro era do meio, e a tela so desenhava a primeira e a ultima. */
  it('as colunas do meio descem com nome, e nenhuma some', () => {
    expect(
      linhasDaTabela({
        tipo: 'tabela',
        titulo: 'Faturamento por mês',
        colunas: ['Mês', 'Bruto', 'Líquido', 'Vendas'],
        linhas: [['dez/2026', 'R$ 3.487,30', 'R$ 3.446,86', '17']],
      }),
    ).toEqual([
      { rotulo: 'dez/2026', apoio: 'Bruto R$ 3.487,30 · Líquido R$ 3.446,86', valor: '17' },
    ])
  })

  it('com duas colunas nao ha linha de apoio', () => {
    expect(
      linhasDaTabela({
        tipo: 'tabela',
        titulo: 'Quem deve',
        colunas: ['Cliente', 'Em aberto'],
        linhas: [['Ana', 'R$ 10,00']],
      }),
    ).toEqual([{ rotulo: 'Ana', apoio: null, valor: 'R$ 10,00' }])
  })
})

describe('os botoes de uma proposta — TRI-032', () => {
  const proposta = (id: string, confirmationId: string): Mensagem => ({
    id,
    autor: 'assistente',
    canal: 'app',
    texto: 'Posso confirmar?',
    blocos: [
      {
        tipo: 'confirmacao',
        pergunta: 'Confirma?',
        acao: `${ACAO_RESPONDER}${RESPOSTA_SIM}`,
        acaoRecusar: `${ACAO_RESPONDER}${RESPOSTA_NAO}`,
        confirmationId,
      },
    ],
    data: HOJE,
  })
  const antiga = proposta('m-1', 'c-1')
  const nova = proposta('m-2', 'c-2')

  it('so a ultima proposta tem botoes, e so ate o toque', () => {
    expect(blocosVisiveis(antiga, [antiga], null)).toHaveLength(1)
    expect(blocosVisiveis(antiga, [antiga, nova], null)).toEqual([])
    expect(blocosVisiveis(nova, [antiga, nova], null)).toHaveLength(1)
    expect(blocosVisiveis(nova, [antiga, nova], 'm-2')).toEqual([])
  })

  it('o que nao e proposta continua na tela', () => {
    const comTela: Mensagem = {
      ...antiga,
      id: 'm-0',
      blocos: [{ tipo: 'confirmacao', pergunta: 'Abrir contas?', acao: '/contas' }],
    }
    expect(blocosVisiveis(comTela, [comTela, nova], null)).toEqual(comTela.blocos)
  })

  it('o toque diz a proposta ao agente', async () => {
    const enviados: unknown[][] = []
    const r = await responderProposta(
      { texto: RESPOSTA_SIM, confirmationId: 'c-1' },
      CONTEXTO_VAZIO,
      async (...args) => {
        enviados.push(args)
        return { status: 'respondeu', resposta: { kind: 'answer', text: 'Pronto.' } }
      },
      fontes({}),
    )
    expect(enviados).toEqual([[RESPOSTA_SIM, { confirmationId: 'c-1' }]])
    expect(r.texto).toBe('Pronto.')
  })

  it('a proposta na tela e a ultima, ate o toque; sem conversa, nenhuma — TRI-093', () => {
    const comProposta = (id: string, confirmationId: string): Mensagem => ({
      id,
      autor: 'assistente',
      canal: 'app',
      texto: 'Posso?',
      data: '2026-12-23',
      blocos: respostaDoAgente(
        { kind: 'confirmation', text: 'Posso?', confirmationId },
        CONTEXTO_VAZIO,
      ).blocos,
    })
    const conversa = [comProposta('m-1', 'c-1'), comProposta('m-2', 'c-2')]
    expect(propostaNaTela(conversa, null)).toBe('c-2')
    expect(propostaNaTela(conversa, 'm-1')).toBe('c-2')
    expect(propostaNaTela(conversa, 'm-2')).toBeNull()
    expect(propostaNaTela([], null)).toBeNull()
  })

  it('texto digitado diz ao servidor qual proposta a tela mostra', async () => {
    const enviados: unknown[] = []
    const agente: EnviarAoAgente = async (...args) => {
      enviados.push(args)
      return { status: 'respondeu', resposta: { kind: 'answer', text: 'Pronto.' } }
    }
    for (const naTela of ['c-1', null]) {
      await enviarMensagem({ texto: 'pode', propostaNaTela: naTela }, CONTEXTO_VAZIO, agente)
    }
    expect(enviados).toEqual([
      ['pode', { visibleConfirmationId: 'c-1' }],
      ['pode', { visibleConfirmationId: null }],
    ])
  })

  it('toque sem resposta: diz que repetir o toque nao grava duas vezes', async () => {
    const r = await responderProposta(
      { texto: RESPOSTA_SIM, confirmationId: 'c-1' },
      CONTEXTO_VAZIO,
      async () => ({ status: 'sem_resposta', motivo: 'Sem conexão.' }),
      fontes({}),
    )
    expect(r.intencao).toBe(FALHA_DO_AGENTE)
    expect(r.texto).toMatch(/^Sem conexão\. .*não grava duas vezes/)
  })
})
