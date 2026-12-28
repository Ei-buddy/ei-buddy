import { InMemoryInvoices } from '@na-regua/core'
import { createFakeInvoiceIssuer } from '@na-regua/fiscal'
import { createFakeMessageSender } from '@na-regua/whatsapp'
import { describe, expect, it } from 'vitest'
import { AGENDA } from '../agenda.js'
import { QUEUES } from '../queues.js'
import { consumirGuardaDoXml } from './invoice-xml-archive.js'
import type { ConsumerDeps } from './types.js'

/** O job que guarda o XML das notas — RNF-037, NR-267. */

const deps = (over: Partial<ConsumerDeps>): ConsumerDeps => ({
  ambienteFiscal: 'homologacao',
  invoices: createFakeInvoiceIssuer(),
  invoiceRequests: new InMemoryInvoices(),
  messages: createFakeMessageSender(),
  overdue: { listOverdue: async () => [] },
  enqueue: { add: async () => {} },
  now: () => new Date('2026-12-22T12:00:00Z'),
  conversations: {
    deleteMessagesOlderThan: async () => 0,
    closeConversationsWithoutMessages: async () => 0,
  },
  listTenantIds: async () => ['e1', 'e2', 'e3'],
  ...over,
})

/** Cada loja tem um arquivo pendente; `falham` sao as que o provedor recusa. */
function xml(falham: readonly string[] = [], semBanco: readonly string[] = []) {
  const guardados: string[] = []
  const guarda: NonNullable<ConsumerDeps['xml']> = {
    archive: {
      listPending: async (companyId) => {
        if (semBanco.includes(companyId)) throw new Error('banco lento')
        return [
          {
            kind: 'nfce',
            event: 'authorization',
            invoiceId: companyId,
            path: '/arquivos/1.xml',
            accessKey: null,
          },
        ]
      },
      store: async (companyId) => void guardados.push(companyId),
      findBySale: async () => undefined,
    },
    downloader: {
      download: async (companyId) => {
        if (falham.includes(companyId)) throw new Error('403')
        return '<nfe/>'
      },
    },
  }
  return { guarda, guardados }
}

describe('guarda do XML', () => {
  it('esta na agenda, de hora em hora, sem guardar falha para sempre', () => {
    const a = AGENDA.find((x) => x.fila === QUEUES.invoiceXmlArchive)
    expect(a?.cron).toBe('43 * * * *')
    expect(a?.opts?.attempts).toBe(1)
    expect(a?.opts?.removeOnFail).not.toBe(false)
  })

  it('percorre todas as lojas', async () => {
    const x = xml()
    const r = await consumirGuardaDoXml(deps({ xml: x.guarda }))
    expect(r).toEqual({ outcome: 'archived', detalhes: { guardados: 3, aindaSemArquivo: 0 } })
    expect(x.guardados).toEqual(['e1', 'e2', 'e3'])
  })

  it('a loja que falha nao segura as outras, e a falha aparece', async () => {
    const x = xml(['e1'], ['e2'])
    await expect(consumirGuardaDoXml(deps({ xml: x.guarda }))).rejects.toThrow(
      /2 arquivo\(s\) nao baixaram, 1 guardado/,
    )
    expect(x.guardados).toEqual(['e3'])
  })

  it('sem provedor de verdade, nao ha o que baixar', async () => {
    expect((await consumirGuardaDoXml(deps({}))).outcome).toBe('skipped')
  })
})
