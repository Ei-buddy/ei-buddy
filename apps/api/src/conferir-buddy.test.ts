import { describe, expect, it, vi } from 'vitest'
import { criarConsultaDoModelo, criarConsultaDoNumero } from './conferir-buddy.js'

/** As respostas da OpenAI e da Meta, traduzidas — NR-286. */

const responder = (status: number, corpo: unknown = {}) =>
  vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
    Response.json(corpo, { status }),
  )

describe('o modelo', () => {
  const perguntar = (buscar: typeof fetch, modelo = 'openai/gpt-x') =>
    criarConsultaDoModelo({ apiKey: 'chave', modelo }, buscar).perguntar()

  it('pergunta de verdade, ao modelo configurado, sem guardar a conversa', async () => {
    const buscar = responder(200)
    expect(await perguntar(buscar)).toEqual({ situacao: 'responde' })
    const [url, init] = buscar.mock.calls[0]!
    expect(url).toBe('https://api.openai.com/v1/responses')
    expect(init?.headers).toMatchObject({ authorization: 'Bearer chave' })
    expect(JSON.parse(init?.body as string)).toMatchObject({ model: 'gpt-x', store: false })
  })

  it.each([
    [401, {}, 'chave-recusada'],
    [429, { error: { code: 'insufficient_quota' } }, 'sem-credito'],
    [404, { error: { code: 'model_not_found' } }, 'modelo-indisponivel'],
    [403, {}, 'modelo-indisponivel'],
    /* Limite por minuto passa sozinho: nao e falta de credito. */
    [429, { error: { code: 'rate_limit_exceeded' } }, 'nao-conferido'],
    [500, {}, 'nao-conferido'],
  ])('%i %o vira %s', async (status, corpo, situacao) => {
    expect((await perguntar(responder(status, corpo))).situacao).toBe(situacao)
  })

  it('rede fora do ar nao derruba a conferencia', async () => {
    const fora = vi.fn(async () => Promise.reject(new Error('ECONNREFUSED')))
    expect((await perguntar(fora)).situacao).toBe('nao-conferido')
  })

  it.each([
    [new DOMException('x', 'TimeoutError'), 'tempo esgotado em 20 s'],
    [new TypeError('fetch failed', { cause: { code: 'ENOTFOUND' } }), 'ENOTFOUND'],
    /* A frase real do Node, que traz o cabecalho inteiro. */
    [
      new TypeError('Headers.append: "Bearer sk-segredo" is an invalid header value.'),
      'a chave cadastrada tem caractere invalido',
    ],
  ])('diz por que nao respondeu, sem repetir a mensagem do erro', async (erro, motivo) => {
    const r = await perguntar(vi.fn(async () => Promise.reject(erro)))
    expect(r).toEqual({
      situacao: 'nao-conferido',
      motivo: `a OpenAI nao respondeu (${motivo})`,
    })
  })

  it('outro provedor nao recebe a chave da OpenAI', async () => {
    const buscar = responder(200)
    expect((await perguntar(buscar, 'outro/modelo')).situacao).toBe('nao-conferido')
    expect(buscar).not.toHaveBeenCalled()
  })
})

describe('o numero do WhatsApp', () => {
  const consultar = (buscar: typeof fetch) =>
    criarConsultaDoNumero({ apiToken: 'token', phoneNumberId: '123' }, buscar)()

  it('no ar, com a qualidade que a Meta da', async () => {
    const buscar = responder(200, { quality_rating: 'GREEN', id: '123' })
    expect(await consultar(buscar)).toEqual({ situacao: 'no-ar', qualidade: 'GREEN' })
    expect(buscar.mock.calls[0]![0]).toMatch(
      /^https:\/\/graph\.facebook\.com\/v\d+\.0\/123\?fields=quality_rating$/,
    )
  })

  /* Com o Fake no ar, o token dele nao pode ir parar na Meta — NR-418. */
  it('pergunta no mesmo endereco para onde o adapter envia', async () => {
    const buscar = responder(200)
    await criarConsultaDoNumero(
      { apiToken: 'token', phoneNumberId: '123', baseUrl: 'http://127.0.0.1:4010' },
      buscar,
    )()
    expect(buscar.mock.calls[0]![0]).toMatch(/^http:\/\/127\.0\.0\.1:4010\/v\d+\.0\/123\?/)
  })

  it.each([
    [400, { error: { code: 190 } }, 'recusado'],
    [400, { error: { code: 100 } }, 'recusado'],
    [500, {}, 'nao-conferido'],
  ])('%i %o vira %s', async (status, corpo, situacao) => {
    expect((await consultar(responder(status, corpo))).situacao).toBe(situacao)
  })
})
