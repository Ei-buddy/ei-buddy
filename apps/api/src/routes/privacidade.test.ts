import { existsSync } from 'node:fs'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { exportManifestSchema } from '@na-regua/contracts'
import { COLECOES_DA_EXPORTACAO, InMemoryAuditTrail, InMemoryFileStorage } from '@na-regua/core'
import Fastify, { type FastifyInstance } from 'fastify'
import { strFromU8, unzipSync } from 'fflate'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { criarPacoteDeExportacao } from '../pacote-de-exportacao.js'
import { registerErrorHandler } from '../plugins/error-handler.js'
import type { AuthenticatedPrincipal } from '../plugins/execution-context.js'
import { registerRateLimit } from '../plugins/rate-limit.js'
import {
  CABECALHO_DO_CONTEUDO,
  type PrivacidadeDeps,
  registerPrivacidadeRoutes,
} from './privacidade.js'

/**
 * As rotas dos direitos do titular — NR-086, RF-125, RF-127.
 *
 * Quem pode o que fica em `core` e e testado la. O que se prova AQUI e a
 * fiacao: que o pacote baixado abre e bate com o manifesto, que nada fica no
 * servidor, e que o id vem do caminho e nao do corpo.
 *
 * Falsos em vez de Postgres: a leitura das 21 colecoes e a anonimizacao
 * transacional sao exercitadas por `packages/db/src/privacidade.test`.
 */

const PRINCIPAL: AuthenticatedPrincipal = {
  companyId: 'empresa-1',
  userId: 'usuario-1',
  role: 'owner',
}

/** Uma linha por colecao, a nao ser no que o teste disser. */
type LerPagina = PrivacidadeDeps['source']['readPage']
const umaLinha: LerPagina = async () => ({ rows: [{ id: 'c1' }], nextCursor: undefined })

async function buildApp(
  principal: AuthenticatedPrincipal | null = PRINCIPAL,
  readPage: LerPagina = umaLinha,
  storage = new InMemoryFileStorage(),
) {
  const app = Fastify({ logger: false })
  registerErrorHandler(app)
  await registerRateLimit(app)
  app.addHook('onRequest', async (request) => {
    if (principal !== null) request.principal = principal
  })

  const deps = {
    source: {
      /*
       * TODAS as colecoes, e nao uma amostra.
       *
       * A primeira versao deste falso declarava saber ler `customers` so, e a
       * rota respondeu 500: `confereQueNadaFicouDeFora`, em `core`, recusa
       * exportar quando o repositorio nao cobre o contrato inteiro. A guarda
       * pegou o proprio teste — que e o comportamento que ela existe para ter.
       */
      collections: () => COLECOES_DA_EXPORTACAO,
      readPage,
    },
    criarPacote: criarPacoteDeExportacao,
    storage,
    subjects: {
      findCustomer: async (_c: string, id: string) => ({
        id,
        name: 'Maria',
        phone: '41988887777',
        email: null,
        taxId: null,
        address: null,
        walletBalanceCents: 0,
        anonymizedAt: null,
      }),
      anonymizeCustomer: async () => ({
        salesPreserved: 3,
        receivablesPreserved: 1,
        fiscalDocumentsPreserved: 2,
        messagesDeleted: 0,
      }),
    },
    audit: new InMemoryAuditTrail(),
  } as unknown as PrivacidadeDeps

  registerPrivacidadeRoutes(app, deps)
  return { app }
}

let app: FastifyInstance

afterEach(async () => {
  await app?.close()
})

describe('exportar — RF-125, NR-284', () => {
  /** Uma pasta temporaria so do teste, para ver o que a exportacao deixa nela. */
  let temporaria: string

  beforeEach(async () => {
    temporaria = await mkdtemp(join(tmpdir(), 'teste-exportacao-'))
    vi.stubEnv('TMPDIR', temporaria)
  })

  afterEach(async () => {
    vi.unstubAllEnvs()
    await rm(temporaria, { recursive: true, force: true })
  })

  const exportar = () => app.inject({ method: 'POST', url: '/privacidade/exportacoes' })

  it('devolve um zip que abre, com um arquivo por colecao e o manifesto', async () => {
    const paginas = [
      { rows: [{ id: 'v1', nota: 'pão de açúcar' }, { id: 'v2' }], nextCursor: 'v2' },
      { rows: [{ id: 'v3', nota: null }], nextCursor: undefined },
    ]
    const c = await buildApp(PRINCIPAL, async (_empresa, colecao, cursor) => {
      if (colecao === 'sales') return paginas[cursor === undefined ? 0 : 1]!
      return { rows: colecao === 'quotes' ? [] : [{ id: 'c1' }], nextCursor: undefined }
    })
    app = c.app

    const r = await exportar()

    expect(r.statusCode).toBe(200)
    expect(r.headers['content-type']).toBe('application/zip')
    expect(r.headers['content-disposition']).toMatch(
      /^attachment; filename="eibuddy-dados-\d{4}-\d{2}-\d{2}\.zip"$/,
    )

    const arquivos = unzipSync(r.rawPayload)
    const manifesto = exportManifestSchema.parse(JSON.parse(strFromU8(arquivos['manifest.json']!)))
    expect(manifesto.collections.map((x) => x.name)).toEqual([...COLECOES_DA_EXPORTACAO])

    /* O manifesto e o que permite conferir se veio tudo, entao ele tem de bater
       com o que esta em cada arquivo — inclusive na colecao vazia. */
    for (const colecao of manifesto.collections) {
      const linhas = strFromU8(arquivos[colecao.file]!).split('\n').filter(Boolean)
      expect(linhas, colecao.name).toHaveLength(colecao.rows)
    }

    /* As duas paginas, na ordem, com acento e nulo preservados. */
    expect(
      strFromU8(arquivos['sales.jsonl']!)
        .trimEnd()
        .split('\n')
        .map((l) => JSON.parse(l)),
    ).toEqual([{ id: 'v1', nota: 'pão de açúcar' }, { id: 'v2' }, { id: 'v3', nota: null }])

    expect(strFromU8(arquivos['LEIA-ME.txt']!)).toContain('Notas fiscais (NFC-e): 1')
  })

  /* A foto e dado da loja: sem ela o pacote PARECERIA completo — NR-285. */
  it('leva as fotos e os anexos, e diz qual nao achou', async () => {
    const storage = new InMemoryFileStorage()
    await storage.put('empresa-1/f1.jpg', new Uint8Array([1, 2, 3]))
    const c = await buildApp(
      PRINCIPAL,
      async (_empresa, colecao) => ({
        rows:
          colecao === 'attachments'
            ? [
                { id: 'f1', storage_path: 'empresa-1/f1.jpg' },
                { id: 'f2', storage_path: 'empresa-1/f2.pdf' },
              ]
            : [],
        nextCursor: undefined,
      }),
      storage,
    )
    app = c.app

    const arquivos = unzipSync((await exportar()).rawPayload)

    expect([...arquivos['arquivos/f1.jpg']!]).toEqual([1, 2, 3])
    expect(JSON.parse(strFromU8(arquivos['manifest.json']!)).files).toEqual({
      exported: 1,
      missing: ['f2.pdf'],
    })
    expect(strFromU8(arquivos['LEIA-ME.txt']!)).toContain('Não encontrados no servidor: f2.pdf.')
  })

  it('diz no cabecalho o que veio, com o nome em portugues', async () => {
    const c = await buildApp()
    app = c.app

    const cabecalho = (await exportar()).headers[CABECALHO_DO_CONTEUDO] as string
    const conteudo = JSON.parse(decodeURIComponent(cabecalho)) as [string, number][]

    expect(conteudo).toHaveLength(COLECOES_DA_EXPORTACAO.length)
    expect(conteudo).toContainEqual(['Itens das devoluções', 1])
  })

  /* A base inteira de uma loja nao pode ficar esquecida no servidor. */
  it('nao deixa nada no disco depois de enviar', async () => {
    const c = await buildApp()
    app = c.app

    expect((await exportar()).statusCode).toBe(200)
    await vi.waitFor(async () => expect(await readdir(temporaria)).toEqual([]))
  })

  it('erro no meio vira erro, e nao pacote cortado; e nada fica no disco', async () => {
    let chamadas = 0
    let haviaPasta = false
    const c = await buildApp(PRINCIPAL, async () => {
      chamadas += 1
      if (chamadas === 5) {
        haviaPasta = existsSync(temporaria) && (await readdir(temporaria)).length === 1
        throw new Error('banco caiu')
      }
      return { rows: [{ id: 'c1' }], nextCursor: undefined }
    })
    app = c.app

    const r = await exportar()

    expect(r.statusCode).toBe(500)
    expect(r.headers['content-type']).toContain('application/json')
    /* Prova que havia o que apagar: sem isto, o teste passaria mesmo que a
       pasta temporaria fosse outra. */
    expect(haviaPasta).toBe(true)
    expect(await readdir(temporaria)).toEqual([])
  })

  /* Duas lojas exportando juntas: cada uma recebe so o que e dela. */
  it('duas exportacoes ao mesmo tempo nao se misturam', async () => {
    let n = 0
    const c = await buildApp(null, async (empresa) => ({
      rows: [{ id: empresa }],
      nextCursor: undefined,
    }))
    app = c.app
    app.addHook('onRequest', async (request) => {
      n += 1
      request.principal = { ...PRINCIPAL, companyId: `empresa-${n}` }
    })

    const respostas = await Promise.all([exportar(), exportar()])
    const donos = respostas.map((r) =>
      strFromU8(unzipSync(r.rawPayload)['customers.jsonl']!).trim(),
    )

    expect(donos.sort()).toEqual(['{"id":"empresa-1"}', '{"id":"empresa-2"}'])
  })

  it('quem so opera a loja nao exporta', async () => {
    const c = await buildApp({ ...PRINCIPAL, role: 'staff' })
    app = c.app
    expect((await exportar()).statusCode).toBe(403)
  })

  it('recusa sem sessao', async () => {
    const c = await buildApp(null)
    app = c.app

    expect((await exportar()).statusCode).toBe(401)
  })
})

describe('anonimizar — RF-127, RF-128', () => {
  const pedido = (url: string, payload: Record<string, unknown>) =>
    app.inject({ method: 'POST', url, payload })

  it('devolve o comprovante, com o que ficou e por que', async () => {
    const c = await buildApp()
    app = c.app

    const r = await pedido('/clientes/cli-9/anonimizacao', {
      reason: 'titular pediu por e-mail em 09/09',
    })

    /* 200 e nao 201: nada foi criado. E o corpo e o COMPROVANTE — o titular
       pediu exclusao e recebeu anonimizacao, e a diferenca precisa estar
       escrita. */
    expect(r.statusCode).toBe(200)
    expect(r.json().customerId).toBe('cli-9')
    expect(r.json().scrubbedFields).toContain('street')
    expect(r.json().preserved.map((p: { rows: number }) => p.rows)).toEqual([3, 1, 2])
  })

  /*
   * O id vem do CAMINHO. Aceitar o do corpo abriria espaco para discordarem, e
   * a anonimizacao cairia em outra pessoa — numa operacao que nao desfaz.
   */
  it('ignora o id do corpo e usa o do caminho', async () => {
    const c = await buildApp()
    app = c.app

    const r = await pedido('/clientes/cli-9/anonimizacao', {
      customerId: 'cli-OUTRO',
      reason: 'titular pediu por e-mail em 09/09',
    })

    expect(r.json().customerId).toBe('cli-9')
  })

  /* O motivo e o fundamento legal da operacao, e vai para a trilha. */
  it('recusa sem motivo', async () => {
    const c = await buildApp()
    app = c.app

    expect((await pedido('/clientes/cli-9/anonimizacao', {})).statusCode).toBe(400)
  })

  it('recusa motivo curto demais para explicar nada', async () => {
    const c = await buildApp()
    app = c.app

    expect((await pedido('/clientes/cli-9/anonimizacao', { reason: 'pediu' })).statusCode).toBe(400)
  })
})
