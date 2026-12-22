import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  RAMOS_ATIVIDADE,
  certificadoDaSituacao,
  enviarCertificado,
  opcoesDeRamo,
  ramoDaLista,
} from './empresa-api'

/** Envio do certificado A1 — NR-214: a validade passou a ser opcional. */

const situacao = (venceEm: string | null) => ({
  hasToken: false,
  hasCertificate: true,
  certificateExpiresAt: venceEm,
  hasCscProduction: false,
  hasCscHomologation: false,
  focus: { available: false, syncedAt: null, error: null },
})

const arquivo = (nome = 'a1.pfx') => new File([new Uint8Array([1, 2, 3, 4])], nome)

describe('enviarCertificado', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('sem a validade digitada, nao manda o campo — o servidor le do arquivo', async () => {
    const fetch = vi.fn(async (_url: string, _init?: RequestInit) =>
      Response.json(situacao('2099-12-31')),
    )
    vi.stubGlobal('fetch', fetch)

    const r = await enviarCertificado(arquivo(), 'segredo', '')

    const corpo = JSON.parse(String(fetch.mock.calls[0]?.[1]?.body))
    expect(corpo).toEqual({ certificateBase64: 'AQIDBA==', certificatePassword: 'segredo' })
    /* A tela mostra a data que o servidor confirmou. */
    expect(r).toMatchObject({
      ok: true,
      certificado: { validoAte: '2099-12-31', status: 'valido' },
    })
  })

  it('com a validade digitada, ela vai junto', async () => {
    const fetch = vi.fn(async (_url: string, _init?: RequestInit) =>
      Response.json(situacao('2028-06-30')),
    )
    vi.stubGlobal('fetch', fetch)

    await enviarCertificado(arquivo('a1.P12'), 'segredo', '2028-06-30')

    expect(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body)).certificateExpiresAt).toBe(
      '2028-06-30',
    )
  })

  it('a recusa do servidor (senha errada) chega como mensagem', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json(
          { error: { message: 'A senha não abre este certificado. Confira e envie de novo.' } },
          { status: 400 },
        ),
      ),
    )
    expect(await enviarCertificado(arquivo(), 'errada', '')).toEqual({
      ok: false,
      error: 'A senha não abre este certificado. Confira e envie de novo.',
    })
  })

  it('sem senha ou com outra extensao nem chega a enviar', async () => {
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    expect((await enviarCertificado(arquivo(), '', '')).ok).toBe(false)
    expect((await enviarCertificado(arquivo('a1.pdf'), 'segredo', '')).ok).toBe(false)
    expect(fetch).not.toHaveBeenCalled()
  })
})

describe('certificadoDaSituacao — a tela ao abrir', () => {
  it('sem certificado guardado, nada', () => {
    expect(
      certificadoDaSituacao({ hasCertificate: false, certificateExpiresAt: null }, '2026-11-12'),
    ).toBeNull()
  })

  it('guardado e valido; vence hoje ainda vale', () => {
    expect(
      certificadoDaSituacao(
        { hasCertificate: true, certificateExpiresAt: '2026-11-12' },
        '2026-11-12',
      ),
    ).toEqual({ status: 'valido', nomeArquivo: 'Certificado A1', validoAte: '2026-11-12' })
  })

  it('guardado e vencido', () => {
    expect(
      certificadoDaSituacao(
        { hasCertificate: true, certificateExpiresAt: '2026-11-11' },
        '2026-11-12',
      )?.status,
    ).toBe('expirado')
  })
})

describe('aliquota do ISS para a api — DEC-031', () => {
  it('converte o que se digita em numero', async () => {
    const { aliquotaParaApi } = await import('./empresa-api')
    expect(aliquotaParaApi('2,79')).toEqual({ issRatePercent: 2.79 })
    expect(aliquotaParaApi('5')).toEqual({ issRatePercent: 5 })
    /* O ponto era apagado: 2.79% ia como 279%, e a api recusava. */
    expect(aliquotaParaApi('2.79')).toEqual({ issRatePercent: 2.79 })
    expect(aliquotaParaApi(' 2,5 % ')).toEqual({ issRatePercent: 2.5 })
  })

  it('vazio nao viaja; texto que nao e numero vai como esta, para o servidor recusar', async () => {
    const { aliquotaParaApi } = await import('./empresa-api')
    expect(aliquotaParaApi('   ')).toEqual({})
    expect(aliquotaParaApi('abc')).toEqual({ issRatePercent: 'abc' })
  })
})

describe('ramo de atividade — NR-277', () => {
  it('o que a web gravou sem acento e o que o app gravou com acento sao o mesmo ramo', () => {
    expect(ramoDaLista('Comercio varejista de alimentos')).toBe('Comércio varejista de alimentos')
    expect(ramoDaLista('Farmácia e saúde')).toBe('Farmácia e saúde')
    expect(RAMOS_ATIVIDADE).toContain(ramoDaLista('Salao de beleza e estetica'))
  })

  it('o ramo que nao esta na lista passa intacto e vira opcao do seletor', () => {
    const daReceita = 'Comércio varejista de artigos de óptica'
    expect(ramoDaLista(daReceita)).toBe(daReceita)
    expect(opcoesDeRamo(daReceita)[0]).toBe(daReceita)
    expect(opcoesDeRamo(daReceita)).toHaveLength(RAMOS_ATIVIDADE.length + 1)
  })

  it('sem ramo, ou com um da lista, as opcoes sao so as da lista', () => {
    expect(opcoesDeRamo('')).toBe(RAMOS_ATIVIDADE)
    expect(opcoesDeRamo('Pet shop')).toBe(RAMOS_ATIVIDADE)
  })
})
