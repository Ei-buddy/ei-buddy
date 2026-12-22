import assert from 'node:assert/strict'
import { test } from 'node:test'
import { avaliar, perguntar } from './vigia.mjs'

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
