import { describe, expect, it } from 'vitest'
import { ambienteDaChave, criarContaAsaas, EVENTOS_DA_MENSALIDADE } from './asaas-conta.js'
import { criarProvedorDeAssinaturaAsaas } from './asaas-subscription-provider.js'

const URL_DO_AVISO = 'https://api.exemplo.com.br/webhooks/asaas/plataforma'
const TOKEN = 'token-inventado-para-o-teste-do-aviso'

/** Uma conta do Asaas em memoria, com a forma da API: caminhos, metodos e campos. */
function conta(inicial: {
  webhooks?: Record<string, unknown>[]
  chaves?: Record<string, unknown>[]
  situacao?: Record<string, unknown>
  responder?: (metodo: string, caminho: string) => Response | undefined
}) {
  const webhooks = [...(inicial.webhooks ?? [])]
  const chaves = [...(inicial.chaves ?? [])]
  const pedidos: string[] = []
  const json = (c: unknown, status = 200) => new Response(JSON.stringify(c), { status })
  const fetchFalso: typeof globalThis.fetch = async (entrada, init) => {
    const url = new URL(String(entrada))
    const caminho = url.pathname.replace('/v3', '')
    const metodo = init?.method ?? 'GET'
    const corpo = init?.body === undefined ? {} : JSON.parse(String(init.body))
    pedidos.push(`${metodo} ${caminho}`)
    const trocada = inicial.responder?.(metodo, caminho)
    if (trocada !== undefined) return trocada
    if (caminho === '/myAccount/status/') return json(inicial.situacao ?? { general: 'APPROVED' })
    if (caminho === '/pix/addressKeys') {
      if (metodo === 'POST') chaves.push({ id: 'k1', status: 'AWAITING_ACTIVATION', ...corpo })
      return json({ data: chaves })
    }
    if (caminho === '/webhooks') {
      if (metodo === 'POST') webhooks.push({ id: `wh_${webhooks.length + 1}`, ...corpo })
      return json(metodo === 'POST' ? webhooks.at(-1) : { data: webhooks })
    }
    const um = /^\/webhooks\/(.+)$/u.exec(caminho)
    const achado = webhooks.find((w) => w.id === um?.[1])
    if (metodo === 'PUT' && achado !== undefined) return json(Object.assign(achado, corpo))
    return json({ errors: [{ code: 'not_found' }] }, 404)
  }
  return {
    api: criarContaAsaas({ ambiente: 'sandbox', apiKey: '$aact_hmlg_x', fetch: fetchFalso }),
    webhooks,
    chaves,
    pedidos,
  }
}

const entrada = { url: URL_DO_AVISO, authToken: TOKEN, email: 'alerta@exemplo.com.br' }

describe('webhook da mensalidade — NR-263', () => {
  it('cadastra com o endereco, o token e so os eventos que a api entende', async () => {
    const c = conta({})
    expect(await c.api.garantirWebhook(entrada)).toEqual({
      desfecho: 'criado',
      estavaParado: false,
    })
    expect(c.webhooks).toHaveLength(1)
    expect(c.webhooks[0]).toMatchObject({
      url: URL_DO_AVISO,
      authToken: TOKEN,
      enabled: true,
      interrupted: false,
      sendType: 'SEQUENTIALLY',
      events: [...EVENTOS_DA_MENSALIDADE],
    })
  })

  it('rodar em todo deploy nao cria um segundo', async () => {
    const c = conta({})
    await c.api.garantirWebhook(entrada)
    expect((await c.api.garantirWebhook(entrada)).desfecho).toBe('atualizado')
    expect(c.webhooks).toHaveLength(1)
  })

  it('religa a fila parada e acerta o token trocado', async () => {
    const c = conta({
      webhooks: [{ id: 'wh_9', url: URL_DO_AVISO, enabled: true, interrupted: true }],
    })
    expect(await c.api.garantirWebhook(entrada)).toEqual({
      desfecho: 'atualizado',
      estavaParado: true,
    })
    expect(c.webhooks[0]).toMatchObject({ interrupted: false, authToken: TOKEN })
  })

  it('nao mexe no webhook de outro sistema da mesma conta', async () => {
    const outro = { id: 'wh_1', url: 'https://outro.exemplo.com', enabled: false }
    const c = conta({ webhooks: [{ ...outro }] })
    await c.api.garantirWebhook(entrada)
    expect(c.webhooks[0]).toEqual(outro)
    expect(c.webhooks).toHaveLength(2)
  })

  /* A lista de eventos cadastrada e a que `readWebhook` traduz tem de ser a
     mesma: evento a mais ocupa a fila, e a menos e pagamento que nao chega. */
  it('todo evento cadastrado e entendido por quem le o aviso', () => {
    const provedor = criarProvedorDeAssinaturaAsaas({
      ambiente: 'sandbox',
      apiKey: 'x',
      webhookAuthToken: TOKEN,
    })
    for (const event of EVENTOS_DA_MENSALIDADE) {
      const corpo = JSON.stringify({
        id: 'e',
        event,
        payment: { subscription: 'sub_1', value: 89 },
        subscription: { id: 'sub_1' },
      })
      expect(provedor.readWebhook(corpo, TOKEN).status, event).toBe('accepted')
    }
  })
})

describe('o ensaio — NR-268', () => {
  it('simula o pagamento no sandbox, e recusa a producao antes da rede', async () => {
    const pedidos: string[] = []
    const fetch: typeof globalThis.fetch = async (entrada, init) => {
      pedidos.push(`${init?.method} ${new URL(String(entrada)).pathname}`)
      return new Response('{}', { status: 200 })
    }
    await criarContaAsaas({ ambiente: 'sandbox', apiKey: 'x', fetch }).simularPagamento('pay_1')
    expect(pedidos).toEqual(['POST /v3/sandbox/payment/pay_1/confirm'])

    await expect(
      criarContaAsaas({ ambiente: 'producao', apiKey: 'x', fetch }).simularPagamento('pay_1'),
    ).rejects.toThrow(/sandbox/)
    expect(pedidos).toHaveLength(1)
  })

  it('remove so o webhook do endereco pedido', async () => {
    const pedidos: string[] = []
    const fetch: typeof globalThis.fetch = async (entrada, init) => {
      pedidos.push(`${init?.method} ${new URL(String(entrada)).pathname}`)
      const data = [
        { id: 'w1', url: 'https://a.exemplo/x' },
        { id: 'w2', url: 'https://b.exemplo/y' },
      ]
      return new Response(JSON.stringify({ data }), { status: 200 })
    }
    const api = criarContaAsaas({ ambiente: 'sandbox', apiKey: 'x', fetch })
    expect(await api.removerWebhook('https://b.exemplo/y')).toBe(true)
    expect(await api.removerWebhook('https://c.exemplo/z')).toBe(false)
    expect(pedidos).toEqual(['GET /v3/webhooks', 'DELETE /v3/webhooks/w2', 'GET /v3/webhooks'])
  })
})

describe('a rede falha — NR-266', () => {
  /** Falha as `n` primeiras chamadas e depois responde vazio. */
  const instavel = (n: number) => {
    const metodos: string[] = []
    const fetch: typeof globalThis.fetch = async (_e, init) => {
      metodos.push(init?.method ?? 'GET')
      if (metodos.length <= n) throw new DOMException('timeout', 'TimeoutError')
      return new Response(JSON.stringify({ data: [], id: 'k1' }), { status: 200 })
    }
    return { api: criarContaAsaas({ ambiente: 'sandbox', apiKey: 'x', fetch }), metodos }
  }

  it('a leitura tenta mais uma vez antes de dizer que o Asaas nao respondeu', async () => {
    const c = instavel(1)
    expect(await c.api.pendenciasDoCadastro()).toEqual([])
    expect(c.metodos).toEqual(['GET', 'GET'])
  })

  it('duas falhas seguidas sobem, dizendo qual consulta foi', async () => {
    const c = instavel(2)
    await expect(c.api.pendenciasDoCadastro()).rejects.toThrow(/situacao da conta/)
  })

  it('escrita nao repete: o pedido pode ter chegado', async () => {
    const metodos: string[] = []
    const fetch: typeof globalThis.fetch = async (_e, init) => {
      metodos.push(init?.method ?? 'GET')
      if (init?.method === 'POST') throw new DOMException('timeout', 'TimeoutError')
      return new Response(JSON.stringify({ data: [] }), { status: 200 })
    }
    const api = criarContaAsaas({ ambiente: 'sandbox', apiKey: 'x', fetch })
    await expect(api.garantirChavePix()).rejects.toThrow(/criar chave Pix/)
    expect(metodos).toEqual(['GET', 'POST'])
  })
})

describe('chave Pix e cadastro', () => {
  it('com chave ativa nao cria outra', async () => {
    const c = conta({ chaves: [{ id: 'k0', status: 'ACTIVE' }] })
    expect(await c.api.garantirChavePix()).toBe('ja-existia')
    expect(c.pedidos).toEqual(['GET /pix/addressKeys'])
  })

  it('sem chave, cria uma aleatoria', async () => {
    const c = conta({})
    expect(await c.api.garantirChavePix()).toBe('criada')
    expect(c.chaves[0]).toMatchObject({ type: 'EVP' })
  })

  it('diz o que falta aprovar, com nome de gente', async () => {
    const c = conta({
      situacao: {
        id: 'a',
        commercialInfo: 'APPROVED',
        documentation: 'PENDING',
        general: 'PENDING',
      },
    })
    expect(await c.api.pendenciasDoCadastro()).toEqual([
      'documentos (PENDING)',
      'aprovacao geral (PENDING)',
    ])
  })

  it('chave recusada lanca com o 401, e a recusa explicada chega na mensagem', async () => {
    const recusada = conta({ responder: () => new Response('{}', { status: 401 }) })
    await expect(recusada.api.pendenciasDoCadastro()).rejects.toMatchObject({ status: 401 })

    const explicada = conta({
      responder: (m) =>
        m === 'POST'
          ? new Response(
              JSON.stringify({ errors: [{ code: 'invalid_x', description: 'Token fraco.' }] }),
              { status: 400 },
            )
          : undefined,
    })
    await expect(explicada.api.garantirWebhook(entrada)).rejects.toThrow(/Token fraco/u)
  })
})

describe('ambienteDaChave', () => {
  it.each([
    ['$aact_prod_000abc', 'producao'],
    ['$aact_hmlg_000abc', 'sandbox'],
    ['$aact_YTU5YTE0', null],
  ])('%s -> %s', (chave, esperado) => {
    expect(ambienteDaChave(chave)).toBe(esperado)
  })
})
