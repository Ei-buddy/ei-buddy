import { afterEach, describe, expect, it, vi } from 'vitest'
import { baixarTitulo } from './financeiro-api'

/** A baixa quando a resposta se perde — TRI-035. */

const DADOS = { amountCents: 2_000, settledOn: '2026-12-23', method: 'pix' as const }
const PODE_TER_ENTRADO =
  'A baixa pode já ter sido registrada. Toque em "Confirmar" de novo: ela não entra duas vezes.'

const responder = (status: number, corpo: string) => async () => new Response(corpo, { status })
const erro = (code: string, message: string) => JSON.stringify({ error: { code, message } })

function baixarCom(resposta: () => Promise<Response>) {
  const pedido = vi.fn((_url: string, _init?: RequestInit) => resposta())
  vi.stubGlobal('fetch', pedido)
  return { pedido, resultado: baixarTitulo('receber', 'titulo-1', DADOS, 'chave-1') }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('baixarTitulo', () => {
  it('manda a chave de quem chamou, e a baixa repetida e sucesso', async () => {
    const { pedido, resultado } = baixarCom(
      responder(200, JSON.stringify({ id: 'baixa-1', amountCents: 2_000, replayed: true })),
    )

    expect(await resultado).toMatchObject({ ok: true, dados: { id: 'baixa-1' } })
    const [url, init] = pedido.mock.calls[0]!
    expect(url).toBe('/api/contas-a-receber/titulo-1/baixas')
    expect(new Headers(init!.headers).get('idempotency-key')).toBe('chave-1')
  })

  it.each([
    ['a conexao cai', () => Promise.reject(new TypeError('failed')), 'Sem conexão.'],
    ['a api nao responde ao site', responder(503, erro('UNAVAILABLE', 'fora')), 'O servidor'],
    ['o caminho devolve uma pagina de erro', responder(502, '<html>'), 'O servidor'],
    ['o sucesso chega cortado', responder(201, '{"id":'), 'O servidor'],
  ])('quando %s, diz que a baixa pode ter entrado', async (_, resposta, motivo) => {
    const r = await baixarCom(resposta).resultado

    expect(r).toMatchObject({ ok: false, semResposta: true })
    expect(!r.ok && r.erro).toContain(motivo)
    expect(!r.ok && r.erro).toContain(PODE_TER_ENTRADO)
  })

  it.each([
    [409, 'CONFLICT', 'Este título já está quitado.'],
    [401, 'UNAUTHORIZED', 'Entre na sua conta para continuar.'],
    [500, 'INTERNAL', 'Algo deu errado do nosso lado.'],
  ])('resposta %i da api e recusa certa, com a mensagem dela', async (status, code, message) => {
    const r = await baixarCom(responder(status, erro(code, message))).resultado

    expect(r).toMatchObject({ ok: false, status, erro: message })
    expect(r).not.toHaveProperty('semResposta')
  })
})
