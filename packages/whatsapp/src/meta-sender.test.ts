import { createHmac } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { criarRemetenteMeta, responderVerificacao } from './meta-sender.js'
import { pedidoDeTexto, verificarContratoDoRemetente } from './message-sender-contract.js'

/**
 * O adapter da Meta contra uma Meta falsa — NR-046, ADR-0014.
 *
 * O duble vive AQUI e nao em `src`: ele nao e produto. O que ele imita e a
 * FORMA da API — o envelope de tres niveis do webhook, o `timestamp` em
 * segundos, os codigos de erro —, nao a regra de negocio dela.
 */

const SEGREDO = 'app-secret-de-teste'
const PHONE_ID = '123456789'

function metaFalsa(resposta?: { status: number; corpo: unknown }) {
  const enviados: { url: string; corpo: Record<string, unknown> }[] = []

  const fetchFalso: typeof globalThis.fetch = async (entrada, init) => {
    enviados.push({
      url: String(entrada),
      corpo: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
    })

    const r = resposta ?? {
      status: 200,
      corpo: { messages: [{ id: `wamid.${enviados.length}` }] },
    }

    return new Response(JSON.stringify(r.corpo), {
      status: r.status,
      headers: { 'content-type': 'application/json' },
    })
  }

  return { fetchFalso, enviados }
}

function remetente(extra: { fetchFalso?: typeof globalThis.fetch } = {}) {
  const { fetchFalso } = metaFalsa()
  return criarRemetenteMeta({
    phoneNumberId: PHONE_ID,
    apiToken: 'token-de-teste',
    webhookSecret: SEGREDO,
    fetch: extra.fetchFalso ?? fetchFalso,
  })
}

verificarContratoDoRemetente('meta', () => remetente())

const assinar = (corpo: string, segredo = SEGREDO) =>
  `sha256=${createHmac('sha256', segredo).update(corpo, 'utf8').digest('hex')}`

describe('o que e proprio do adapter da Meta', () => {
  it('manda para o endpoint do nosso numero, com o Bearer', async () => {
    const m = metaFalsa()
    await remetente({ fetchFalso: m.fetchFalso }).sendText(pedidoDeTexto())

    expect(m.enviados[0]?.url).toBe(`https://graph.facebook.com/v25.0/${PHONE_ID}/messages`)
    expect(m.enviados[0]?.corpo).toMatchObject({ messaging_product: 'whatsapp', type: 'text' })
  })

  it('desliga a previa do link', async () => {
    const m = metaFalsa()
    await remetente({ fetchFalso: m.fetchFalso }).sendText(pedidoDeTexto())

    /* Previa carregaria a pagina do provedor de pagamento no aparelho do
       cliente antes de ele decidir abrir. */
    expect(m.enviados[0]?.corpo).toMatchObject({ text: { preview_url: false } })
  })

  it('a janela de 24h vira RECUSA, e nao excecao', async () => {
    const { fetchFalso } = metaFalsa({
      status: 400,
      corpo: { error: { code: 131047, message: 're-engagement message' } },
    })

    const r = await remetente({ fetchFalso }).sendText(pedidoDeTexto())

    /*
     * Excecao aqui faria a fila tentar cinco vezes uma coisa que nunca vai
     * sair: passou a janela, e so modelo aprovado entrega. Nao e erro nosso e
     * retentar nao resolve.
     */
    if (r.status !== 'rejected') throw new Error('esperava recusa')
    expect(r.reason).toBe('outside_service_window')
    expect(r.message).toMatch(/24 horas/i)
  })

  /* Codigos da lista da Meta, conferidos em 22/12/2026 — TRI-002. */
  it.each([
    [131_051, 'unsupported_message', /tipo de mensagem/i],
    [131_056, 'rate_limited', /muitas mensagens/i],
  ])('codigo %i vira %s, sem culpar o numero do cliente', async (code, reason, message) => {
    const { fetchFalso } = metaFalsa({ status: 400, corpo: { error: { code, message: 'x' } } })

    const r = await remetente({ fetchFalso }).sendText(pedidoDeTexto())

    if (r.status !== 'rejected') throw new Error('esperava recusa')
    expect(r.reason).toBe(reason)
    expect(r.message).toMatch(message)
    expect(r.message).not.toMatch(/n[uú]mero/i)
  })

  it('erro de infraestrutura LANCA, porque a fila deve retentar', async () => {
    const { fetchFalso } = metaFalsa({
      status: 401,
      corpo: { error: { code: 190, message: 'Invalid OAuth access token' } },
    })

    /* Traduzir token invalido em "recusado" faria a fila desistir de uma
       mensagem que sairia na proxima tentativa. */
    await expect(remetente({ fetchFalso }).sendText(pedidoDeTexto())).rejects.toThrow(/190/)
  })

  it('200 sem id da mensagem LANCA, em vez de fingir que saiu', async () => {
    const { fetchFalso } = metaFalsa({ status: 200, corpo: { messages: [] } })

    /* Sem id nao ha como correlacionar o recibo de entrega: o sistema diria
       que saiu e nada confirmaria. */
    await expect(remetente({ fetchFalso }).sendText(pedidoDeTexto())).rejects.toThrow(/id/i)
  })
})

describe('webhook da Meta — RNF-028', () => {
  const corpoComMensagem = JSON.stringify({
    entry: [
      {
        changes: [
          {
            value: {
              metadata: { display_phone_number: '5541999990000' },
              messages: [
                {
                  id: 'wamid.ABC',
                  from: '5541988887777',
                  timestamp: '1790000000',
                  type: 'text',
                  text: { body: 'tem coca 2l?' },
                },
              ],
            },
          },
        ],
      },
    ],
  })

  it('le a mensagem de dentro do envelope de tres niveis', () => {
    const r = remetente().readInbound(corpoComMensagem, assinar(corpoComMensagem))

    if (r.status !== 'accepted') throw new Error('esperava aceito')
    expect(r.messages).toMatchObject([{ from: '5541988887777', text: 'tem coca 2l?' }])
  })

  it('o timestamp vem em SEGUNDOS', () => {
    const r = remetente().readInbound(corpoComMensagem, assinar(corpoComMensagem))

    if (r.status !== 'accepted') throw new Error('esperava aceito')
    /* Tratar como milissegundos poria toda conversa em 1970. */
    expect(r.messages[0]?.receivedAt).toBe(new Date(1_790_000_000 * 1000).toISOString())
  })

  it('assinatura errada NAO vira 200', () => {
    expect(
      remetente().readInbound(corpoComMensagem, assinar(corpoComMensagem, 'outro')).status,
    ).toBe('invalid_signature')
  })

  it('corpo alterado depois de assinado e recusado', () => {
    /* Aqui o HMAC E sobre o corpo, ao contrario do Asaas. Reserializar depois
       de parsear quebraria a conferencia — e e por isso que a porta recebe os
       bytes crus. */
    const adulterado = corpoComMensagem.replace('coca', 'pinga')
    expect(remetente().readInbound(adulterado, assinar(corpoComMensagem)).status).toBe(
      'invalid_signature',
    )
  })

  it('sem segredo configurado recusa tudo', () => {
    const sem = criarRemetenteMeta({
      phoneNumberId: PHONE_ID,
      apiToken: 'token',
      fetch: async () => new Response('{}'),
    })

    expect(sem.readInbound(corpoComMensagem, assinar(corpoComMensagem)).status).toBe(
      'invalid_signature',
    )
  })

  it('recibo de entrega e IGNORADO, e nao erro', () => {
    const recibo = JSON.stringify({
      entry: [{ changes: [{ value: { statuses: [{ id: 'wamid.ABC', status: 'delivered' }] } }] }],
    })

    /* 4xx faria a Meta reentregar para sempre algo que nunca vamos querer. */
    expect(remetente().readInbound(recibo, assinar(recibo)).status).toBe('ignored')
  })

  const valor = (...messages: object[]) => ({
    value: { metadata: { display_phone_number: '5541999990000' }, messages },
  })
  const texto = (id: string, from = '5541988887777') => ({ id, from, text: { body: id } })
  const recibo = { value: { statuses: [{ id: 'wamid.nossa', status: 'read' }] } }

  /* A Meta junta avisos em qualquer nivel; o que nao for lido some com um 200. */
  it.each([
    ['em messages', [{ changes: [valor(texto('a'), texto('b'), texto('c'))] }]],
    [
      'em changes, com recibo no meio',
      [{ changes: [valor(texto('a'), texto('b')), recibo, valor(texto('c'))] }],
    ],
    [
      'em entry',
      [
        { changes: [recibo] },
        { changes: [valor(texto('a'))] },
        { changes: [valor(texto('b')), valor(texto('c'))] },
      ],
    ],
  ])('le todas as mensagens juntadas %s, na ordem', (_nivel, entry) => {
    const corpo = JSON.stringify({ entry })
    const r = remetente().readInbound(corpo, assinar(corpo))

    if (r.status !== 'accepted') throw new Error('esperava aceito')
    expect(r.messages.map((mensagem) => mensagem.text)).toEqual(['a', 'b', 'c'])
    expect(r.unreadable).toBe(0)
  })

  it('a mensagem ilegivel nao leva as outras junto, e e contada', () => {
    const corpo = JSON.stringify({
      entry: [{ changes: [valor({ id: 'sem-remetente' }, texto('boa'))] }],
    })
    const r = remetente().readInbound(corpo, assinar(corpo))

    expect(r).toMatchObject({ status: 'accepted', messages: [{ text: 'boa' }], unreadable: 1 })
  })

  it('quem usa nome de usuario chega sem telefone: e contado, e nao vira erro — TRI-001', () => {
    const semTelefone = { id: 'wamid.user', from_user_id: 'BR.123', text: { body: 'oi' } }
    const ler = (...mensagens: object[]) => {
      const corpo = JSON.stringify({ entry: [{ changes: [valor(...mensagens)] }] })
      return remetente().readInbound(corpo, assinar(corpo))
    }

    /* 400 faria a Meta reentregar por dias uma mensagem que continuaria igual. */
    expect(ler(semTelefone)).toMatchObject({ status: 'ignored', withoutPhone: 1 })
    expect(ler(semTelefone, texto('boa'))).toMatchObject({
      status: 'accepted',
      messages: [{ text: 'boa' }],
      unreadable: 0,
      withoutPhone: 1,
    })
  })

  it('recibo de falha sai com o motivo e o destinatario, sozinho ou com mensagem — TRI-004', () => {
    const falha = (code?: number) => ({
      value: {
        statuses: [
          { id: 'wamid.nossa', status: 'delivered', recipient_id: '5541988887777' },
          {
            id: 'wamid.nossa',
            status: 'failed',
            recipient_id: '5541988887777',
            ...(code === undefined ? {} : { errors: [{ code, title: 'falhou' }] }),
          },
        ],
      },
    })
    const ler = (...changes: object[]) => {
      const corpo = JSON.stringify({ entry: [{ changes }] })
      return remetente().readInbound(corpo, assinar(corpo))
    }
    const to = '5541988887777'

    expect(ler(falha(131_047))).toMatchObject({
      status: 'ignored',
      failedDeliveries: [{ to, reason: 'outside_service_window', code: 131_047 }],
    })
    expect(ler(falha(131_049), valor(texto('boa')), falha())).toMatchObject({
      status: 'accepted',
      failedDeliveries: [
        { to, reason: null, code: 131_049 },
        { to, reason: null, code: null },
      ],
    })
  })

  it.each([
    ['botao', { interactive: { type: 'button_reply', button_reply: { id: 's', title: 'Pode' } } }],
    [
      'item de lista',
      { interactive: { type: 'list_reply', list_reply: { id: 's', title: 'Pode' } } },
    ],
    ['botao de modelo aprovado', { type: 'button', button: { payload: 's', text: 'Pode' } }],
  ])('o toque em %s vale como o texto dele — TRI-054', (_tipo, conteudo) => {
    const corpo = JSON.stringify({
      entry: [{ changes: [valor({ id: 'wamid.toque', from: '5541988887777', ...conteudo })] }],
    })

    expect(remetente().readInbound(corpo, assinar(corpo))).toMatchObject({
      status: 'accepted',
      messages: [{ text: 'Pode' }],
    })
  })

  it('mensagem sem remetente responde malformed', () => {
    const quebrado = JSON.stringify({
      entry: [{ changes: [{ value: { messages: [{ id: 'wamid.X' }] } }] }],
    })

    expect(remetente().readInbound(quebrado, assinar(quebrado)).status).toBe('malformed')
  })
})

describe('presenca — lido e digitando', () => {
  it('marcar lido manda status read, sem to e sem typing_indicator', async () => {
    const m = metaFalsa({ status: 200, corpo: { success: true } })
    await remetente({ fetchFalso: m.fetchFalso }).markRead('wamid.ABC')

    expect(m.enviados).toHaveLength(1)
    expect(m.enviados[0]?.url).toContain(`/${PHONE_ID}/messages`)
    expect(m.enviados[0]?.corpo).toEqual({
      messaging_product: 'whatsapp',
      status: 'read',
      message_id: 'wamid.ABC',
    })
  })

  it('digitando acrescenta typing_indicator de texto', async () => {
    const m = metaFalsa({ status: 200, corpo: { success: true } })
    await remetente({ fetchFalso: m.fetchFalso }).showTyping('wamid.ABC')

    expect(m.enviados[0]?.url).toContain(`/${PHONE_ID}/messages`)
    expect(m.enviados[0]?.corpo).toEqual({
      messaging_product: 'whatsapp',
      status: 'read',
      message_id: 'wamid.ABC',
      typing_indicator: { type: 'text' },
    })
  })

  it('erro HTTP de presenca nao lanca', async () => {
    const { fetchFalso } = metaFalsa({
      status: 400,
      corpo: { error: { code: 131009, message: 'Parameter value is not valid' } },
    })
    const r = remetente({ fetchFalso })

    /* Id invalido e recusa do provedor. A resposta em texto segue. */
    await expect(r.markRead('wamid.invalido')).resolves.toBeUndefined()
    await expect(r.showTyping('wamid.invalido')).resolves.toBeUndefined()
  })

  it('timeout de presenca nao lanca', async () => {
    const fetchFalso: typeof globalThis.fetch = (_entrada, init) =>
      new Promise((_resolve, reject) => {
        const signal = init?.signal
        if (signal == null) return
        if (signal.aborted) {
          reject(signal.reason)
          return
        }
        signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      })

    const r = criarRemetenteMeta({
      phoneNumberId: PHONE_ID,
      apiToken: 'token-de-teste',
      fetch: fetchFalso,
      timeoutMs: 20,
    })

    await expect(r.markRead('wamid.ABC')).resolves.toBeUndefined()
  })

  it('corpo sem success nao lanca', async () => {
    const { fetchFalso } = metaFalsa({ status: 200, corpo: {} })
    const r = remetente({ fetchFalso })

    await expect(r.markRead('wamid.ABC')).resolves.toBeUndefined()
    await expect(r.showTyping('wamid.ABC')).resolves.toBeUndefined()
  })

  it('falha de rede na presenca nao lanca', async () => {
    const fetchFalso: typeof globalThis.fetch = async () => {
      throw new TypeError('fetch failed')
    }
    const r = criarRemetenteMeta({
      phoneNumberId: PHONE_ID,
      apiToken: 'token-de-teste',
      fetch: fetchFalso,
    })

    await expect(r.showTyping('wamid.ABC')).resolves.toBeUndefined()
  })

  it('lido e digitando nao consomem o mapa de idempotencia do sendText', async () => {
    const m = metaFalsa()
    const r = remetente({ fetchFalso: m.fetchFalso })

    await r.markRead('wamid.1')
    await r.showTyping('wamid.1')
    await r.sendText(pedidoDeTexto({ idempotencyKey: 'chave-a' }))
    await r.sendText(pedidoDeTexto({ idempotencyKey: 'chave-b' }))

    const presenca = m.enviados.filter((e) => e.corpo.status === 'read')
    const textos = m.enviados.filter((e) => e.corpo.type === 'text')

    /* Outra chave ainda manda: o POST de presenca nao entra em `enviadas`. */
    expect(presenca.every((e) => !('to' in e.corpo))).toBe(true)
    expect(textos).toHaveLength(2)
    expect(textos.map((e) => e.corpo.to)).toEqual(['5541999990000', '5541999990000'])
  })
})

describe('handshake de verificacao', () => {
  it('devolve o challenge quando o token bate', () => {
    expect(
      responderVerificacao(
        { mode: 'subscribe', token: 'meu-verify', challenge: '12345' },
        'meu-verify',
      ),
    ).toBe('12345')
  })

  it('token errado nao devolve nada', () => {
    expect(
      responderVerificacao(
        { mode: 'subscribe', token: 'chutado', challenge: '12345' },
        'meu-verify',
      ),
    ).toBeUndefined()
  })

  it('sem verify token configurado, nao verifica', () => {
    expect(
      responderVerificacao({ mode: 'subscribe', token: 'qualquer', challenge: '1' }, undefined),
    ).toBeUndefined()
  })
})
