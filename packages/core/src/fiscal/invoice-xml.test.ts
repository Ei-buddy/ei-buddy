import { ErroDeIntegracao } from '@na-regua/contracts'
import { describe, expect, it } from 'vitest'
import type { ExecutionContext } from '../context.js'
import type { InvoiceXmlArchive, XmlPendente } from '../ports/invoice-xml.js'
import { archiveInvoiceXml, eOXmlDaNota, getInvoiceXml } from './invoice-xml.js'

/** O XML e o documento fiscal, e a guarda e da loja — RNF-037, NR-267. */

const CHAVE = '4'.repeat(44)
const XML = `<nfeProc><infNFe Id="NFe${CHAVE}"/></nfeProc>`
const ctx: ExecutionContext = {
  companyId: 'emp-1',
  userId: 'u1',
  role: 'owner',
  channel: 'app',
  requestId: 'r1',
  now: new Date('2026-12-22T12:00:00Z'),
}

const pendente = (over: Partial<XmlPendente> = {}): XmlPendente => ({
  kind: 'nfce',
  event: 'authorization',
  invoiceId: 'i1',
  path: '/arquivos/1.xml',
  accessKey: CHAVE,
  ...over,
})

function mundo(pendentes: XmlPendente[], arquivos: Record<string, string | undefined | Error>) {
  const guardados = new Map<string, string>()
  const archive: InvoiceXmlArchive = {
    listPending: async (_c, limite) => pendentes.slice(0, limite),
    store: async (_c, item, xml) => void guardados.set(`${item.invoiceId}:${item.event}`, xml),
    findBySale: async () => undefined,
  }
  const downloader = {
    download: async (_c: string, path: string) => {
      const a = arquivos[path]
      if (a instanceof Error) throw a
      return a
    },
  }
  return { archive, downloader, guardados }
}

const fora = new ErroDeIntegracao('fora', { provedor: 'focusnfe', operacao: 'GET' })

describe('eOXmlDaNota', () => {
  it('so aceita XML com a chave da nota', () => {
    expect(eOXmlDaNota(XML, CHAVE)).toBe(true)
    expect(eOXmlDaNota(`\n  ${XML}`, CHAVE)).toBe(true)
    expect(eOXmlDaNota(XML, '5'.repeat(44))).toBe(false)
    expect(eOXmlDaNota('{"mensagem":"nao encontrado"}', CHAVE)).toBe(false)
    expect(eOXmlDaNota('<html>manutencao</html>', CHAVE)).toBe(false)
    /* NFS-e que veio sem chave: so da para conferir que e XML. */
    expect(eOXmlDaNota('<NFSe/>', null)).toBe(true)
  })
})

describe('archiveInvoiceXml', () => {
  it('guarda a autorizacao e o cancelamento, cada um no seu', async () => {
    const evento = `<procEventoNFe><chNFe>${CHAVE}</chNFe></procEventoNFe>`
    const m = mundo(
      [pendente(), pendente({ event: 'cancellation', path: '/arquivos/1-can.xml' })],
      { '/arquivos/1.xml': XML, '/arquivos/1-can.xml': evento },
    )
    expect(await archiveInvoiceXml(m, ctx)).toEqual({ stored: 2, notReady: 0, failed: 0 })
    expect(m.guardados.get('i1:authorization')).toBe(XML)
    expect(m.guardados.get('i1:cancellation')).toBe(evento)
  })

  it('um arquivo que falha, ou de outra nota, nao segura os outros nem e guardado', async () => {
    const m = mundo(
      [
        pendente({ invoiceId: 'fora', path: '/a' }),
        pendente({ invoiceId: 'errado', path: '/b' }),
        pendente({ invoiceId: 'montando', path: '/c' }),
        pendente({ invoiceId: 'bom', path: '/d' }),
      ],
      { '/a': fora, '/b': '<html>erro</html>', '/c': undefined, '/d': XML },
    )
    expect(await archiveInvoiceXml(m, ctx)).toEqual({ stored: 1, notReady: 1, failed: 2 })
    expect([...m.guardados.keys()]).toEqual(['bom:authorization'])
  })
})

describe('getInvoiceXml', () => {
  const comNota = (
    xml: string | null,
    arquivos: Record<string, string | undefined | Error> = {},
  ) => {
    const m = mundo([], arquivos)
    return {
      ...m,
      archive: {
        ...m.archive,
        findBySale: async () => ({
          accessKey: CHAVE,
          xml,
          pending: xml === null ? pendente() : null,
        }),
      },
    }
  }
  const pedido = { saleId: 'v1', kind: 'nfce' } as const

  it('devolve o guardado, com a chave no nome do arquivo', async () => {
    expect(await getInvoiceXml(comNota(XML), ctx, pedido)).toEqual({
      fileName: `nfce-${CHAVE}.xml`,
      xml: XML,
    })
  })

  it('o job ainda nao passou: baixa na hora e ja guarda', async () => {
    const m = comNota(null, { '/arquivos/1.xml': XML })
    expect((await getInvoiceXml(m, ctx, pedido)).xml).toBe(XML)
    expect(m.guardados.get('i1:authorization')).toBe(XML)
  })

  it.each([
    ['provedor fora do ar', fora],
    ['arquivo ainda nao montado', undefined],
  ])('%s: diz para tentar depois', async (_n, arquivo) => {
    const m = comNota(null, { '/arquivos/1.xml': arquivo })
    await expect(getInvoiceXml(m, ctx, pedido)).rejects.toMatchObject({
      code: 'CONFLICT',
      message: expect.stringMatching(/ainda não está disponível/),
    })
  })

  it('venda sem nota responde que nao tem', async () => {
    await expect(getInvoiceXml(mundo([], {}), ctx, pedido)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    })
  })
})
