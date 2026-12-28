import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createServer } from 'node:http'
import { enderecoDoDiscord } from './avisar-discord.mjs'
import { avaliar, lerEstado, perguntar, vigiar } from './vigia.mjs'

const NO_AR = {
  site: { status: 200, ms: 300 },
  api: {
    status: 200,
    ms: 100,
    corpo: {
      status: 'ok',
      checks: { database: { ok: true }, redis: { ok: true } },
      email: 'smtp',
      worker: 'ok',
      filas: 'ok',
      erros: 'ok',
    },
  },
  certificados: [{ host: 'eibuddy.com.br', dias: 60 }],
}
const comApi = (corpo, extra = {}) => ({
  ...NO_AR,
  api: { ...NO_AR.api, ...extra, corpo: { ...NO_AR.api.corpo, ...corpo } },
})
const titulos = (r) => r.map((a) => `${a.nivel}: ${a.titulo}`)

test('tudo no ar nao diz nada', () => assert.deepEqual(avaliar(NO_AR), []))

test('site e api que nao respondem sao erro, com o motivo', () => {
  const r = avaliar({
    ...NO_AR,
    site: { status: null, ms: 1, motivo: 'ECONNREFUSED' },
    api: { status: 502, ms: 1, corpo: undefined },
  })
  assert.deepEqual(titulos(r), ['erro: Site fora do ar', 'erro: Api fora do ar'])
  assert.match(r[0].detalhe, /ECONNREFUSED/)
  assert.match(r[1].detalhe, /502/)
})

test('503 diz QUAL dependencia caiu, e nao so que a api tem problema', () => {
  const r = avaliar(
    comApi({ checks: { database: { ok: true }, redis: { ok: false } } }, { status: 503 }),
  )
  assert.deepEqual(titulos(r), ['erro: Redis fora do ar'])
})

test('worker parado, fila atrasada e taxa de erro sao erro', () => {
  assert.deepEqual(titulos(avaliar(comApi({ worker: 'parado' }))), ['erro: Worker parado'])
  assert.deepEqual(titulos(avaliar(comApi({ filas: 'atrasadas' }))), ['erro: Fila atrasada'])
  assert.deepEqual(titulos(avaliar(comApi({ erros: 'alta' }))), ['erro: Muitos erros'])
})

test('falha na fila e e-mail desligado avisam sem derrubar', () => {
  const r = avaliar(comApi({ filas: 'falhando', email: 'log' }))
  assert.deepEqual(titulos(r), ['aviso: Falha na fila', 'aviso: E-mail desligado'])
})

test('api de versao anterior, sem os sinais novos, nao vira alarme falso', () => {
  const { worker: _w, filas: _f, erros: _e, ...antigo } = NO_AR.api.corpo
  assert.deepEqual(avaliar({ ...NO_AR, api: { ...NO_AR.api, corpo: antigo } }), [])
})

test('certificado perto do fim e erro; o que nao deu para ler, nao', () => {
  const r = avaliar({
    ...NO_AR,
    certificados: [
      { host: 'a', dias: 13.2 },
      { host: 'b', dias: null },
      { host: 'c', dias: -2 },
    ],
  })
  assert.deepEqual(
    r.map((a) => a.detalhe),
    ['a: 13 dia(s) de validade.', 'c: 0 dia(s) de validade.'],
  )
})

test('pergunta de novo antes de acreditar que caiu', async () => {
  const respostas = [new Error('x'), new Response('', { status: 502 }), new Response('{"a":1}')]
  const esperas = []
  const r = await perguntar('https://x', {
    json: true,
    buscar: async () => {
      const p = respostas.shift()
      if (p instanceof Error) throw p
      return p
    },
    esperar: async (ms) => void esperas.push(ms),
  })
  assert.equal(r.status, 200)
  assert.deepEqual(r.corpo, { a: 1 })
  assert.deepEqual(esperas, [20_000, 20_000])
})

test('tres falhas seguidas: fora do ar, com o motivo da ultima', async () => {
  let vezes = 0
  const r = await perguntar('https://x', {
    buscar: async () => {
      vezes += 1
      throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } })
    },
    esperar: async () => {},
  })
  assert.equal(vezes, 3)
  assert.equal(r.status, null)
  assert.equal(r.motivo, 'ENOTFOUND')
})

/* Daqui para baixo, a volta inteira: o Discord e um servidor HTTP de mentira — NR-405. */

const SITE = 'https://eibuddy.com.br'
const API = 'https://api.eibuddy.com.br'
const TOKEN = 'token-secreto-do-webhook'

async function comDiscord(fazer) {
  const canal = { status: 200, cabecalhos: {}, corpos: [] }
  const servidor = createServer((pedido, resposta) => {
    let corpo = ''
    pedido.on('data', (parte) => (corpo += parte))
    pedido.on('end', () => {
      canal.corpos.push(JSON.parse(corpo))
      resposta.writeHead(canal.status, canal.cabecalhos).end('{}')
    })
  })
  await new Promise((ok) => servidor.listen(0, '127.0.0.1', ok))
  canal.webhook = `http://127.0.0.1:${servidor.address().port}/api/webhooks/1/${TOKEN}`
  try {
    await fazer(canal)
  } finally {
    servidor.closeAllConnections()
    await new Promise((ok) => servidor.close(ok))
  }
}

/** `null` = nao responde. Corpo = o que o `/health` devolve. */
function producao() {
  const linhas = []
  let estado = {}
  let relogio = 0
  const volta = async (canal, corpo) => {
    const lidas = [corpo].flat()
    const r = await vigiar([SITE, API], {
      webhook: canal?.webhook,
      links: [`${API}/health`],
      estado,
      agora: () => relogio,
      esperar: async () => {},
      validade: async () => 60,
      escrever: (linha) => linhas.push(linha),
      buscar: async (url) => {
        if (!url.endsWith('/health')) return new Response('ok')
        const atual = lidas.length > 1 ? lidas.shift() : lidas[0]
        if (atual === null)
          throw Object.assign(new TypeError('x'), { cause: { code: 'ECONNREFUSED' } })
        return new Response(JSON.stringify(atual))
      },
    })
    /* Como no workflow: o estado passa pelo disco, e so quando mudou. */
    if (r.mudou) estado = lerEstado(JSON.stringify(r.estado))
    relogio += 20 * 60_000
    return r
  }
  return { volta, linhas }
}

const BEM = NO_AR.api.corpo

test('queda avisa uma vez, nao repete a cada volta, e a volta tambem avisa', () =>
  comDiscord(async (canal) => {
    const { volta, linhas } = producao()
    for (const corpo of [BEM, null, null, null, BEM, BEM]) await volta(canal, corpo)

    assert.equal(canal.corpos.length, 2)
    assert.match(
      canal.corpos[0].content,
      /\*\*Problema na produção\*\*\n- Api fora do ar: Não respondeu/,
    )
    assert.match(
      canal.corpos[1].content,
      /\*\*Resolvido na produção\*\*\n- Api fora do ar \(durou cerca de 60 min\)/,
    )
    for (const corpo of canal.corpos) assert.deepEqual(corpo.allowed_mentions, { parse: [] })
    assert.doesNotMatch(linhas.join('\n'), new RegExp(`${TOKEN}|127\\.0\\.0\\.1`))
  }))

test('worker parado e fila atrasada avisam; a queda da api nao os da por resolvidos', () =>
  comDiscord(async (canal) => {
    const { volta } = producao()
    const parado = { ...BEM, worker: 'parado', filas: 'atrasadas' }
    for (const corpo of [parado, null, parado, BEM]) await volta(canal, corpo)

    const textos = canal.corpos.map((c) => c.content)
    assert.equal(textos.length, 4)
    assert.match(textos[0], /- Worker parado: .*\n- Fila atrasada: /)
    assert.match(textos[1], /Problema.*\n- Api fora do ar/)
    assert.doesNotMatch(textos[1], /Worker/)
    assert.match(textos[2], /Resolvido.*\n- Api fora do ar/)
    assert.doesNotMatch(textos[2], /Worker/)
    assert.match(textos[3], /- Worker parado \(durou .*\n- Fila atrasada \(durou /)
  }))

test('worker reiniciando no deploy nao vira aviso', () =>
  comDiscord(async (canal) => {
    const { volta } = producao()
    const r = await volta(canal, [{ ...BEM, worker: 'parado' }, BEM])
    assert.equal(r.codigo, 0)
    assert.equal(canal.corpos.length, 0)
  }))

test('taxa de erro falha a execucao, mas quem avisa no Discord e a api', () =>
  comDiscord(async (canal) => {
    const { volta } = producao()
    assert.equal((await volta(canal, { ...BEM, erros: 'alta' })).codigo, 1)
    assert.equal(canal.corpos.length, 0)
  }))

test('Discord fora do ar: fica no log, sem o endereco, e a proxima volta avisa', () =>
  comDiscord(async (canal) => {
    const { volta, linhas } = producao()
    canal.status = 500
    assert.equal((await volta(canal, null)).codigo, 1)
    assert.equal(canal.corpos.length, 3)
    assert.match(linhas.join('\n'), /Aviso nao chegou ao Discord::HTTP 500/)
    assert.doesNotMatch(linhas.join('\n'), new RegExp(TOKEN))

    canal.status = 200
    await volta(canal, null)
    await volta(canal, null)
    assert.equal(canal.corpos.length, 4)
  }))

test('sem o secret, tudo como antes', async () => {
  const { volta, linhas } = producao()
  assert.deepEqual(await volta(undefined, null), { codigo: 1, estado: {}, mudou: false })
  assert.match(linhas[0], /^::error title=Api fora do ar::/)
})

test('certificado de cada endereco e um problema proprio', () =>
  comDiscord(async (canal) => {
    let estado = {}
    const volta = async (dias) => {
      const r = await vigiar([SITE, API], {
        webhook: canal.webhook,
        estado,
        esperar: async () => {},
        validade: async (host) => dias[host],
        escrever: () => {},
        buscar: async () => new Response(JSON.stringify(BEM)),
      })
      estado = r.estado
    }
    await volta({ 'eibuddy.com.br': 13, 'api.eibuddy.com.br': 60 })
    await volta({ 'eibuddy.com.br': 12, 'api.eibuddy.com.br': 13 })
    /* Nao deu para ler: nao se sabe, entao continua aberto. */
    await volta({ 'eibuddy.com.br': null, 'api.eibuddy.com.br': 13 })
    await volta({ 'eibuddy.com.br': 80, 'api.eibuddy.com.br': 13 })

    const textos = canal.corpos.map((c) => c.content)
    assert.equal(textos.length, 3)
    assert.match(textos[1], /api\.eibuddy\.com\.br: 13 dia/)
    assert.match(textos[2], /Resolvido.*\n- Certificado vencendo: eibuddy\.com\.br/)
  }))

test('estado perdido ou quebrado vale como vazio', () => {
  for (const texto of ['', '{quebrado', '[]', 'null', '{"x":1}'])
    assert.deepEqual(lerEstado(texto), {})
})

test('so aceita endereco do Discord', () => {
  const bom = 'https://discord.com/api/webhooks/123/abc-D_1'
  assert.equal(enderecoDoDiscord(bom), bom)
  for (const ruim of [
    undefined,
    '',
    'https://discord.com.outro.net/api/webhooks/1/a',
    `${bom}/x`,
  ]) {
    assert.equal(enderecoDoDiscord(ruim), undefined)
  }
})
