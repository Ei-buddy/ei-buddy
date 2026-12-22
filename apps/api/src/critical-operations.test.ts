import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { CRITICAL_ROUTES, CRITICAL_TOOLS } from '@na-regua/observability/node'
import Fastify from 'fastify'
import { beforeAll, describe, expect, it } from 'vitest'

/**
 * A lista do que alerta na primeira falha acompanha o codigo — FR-009, NR-305.
 *
 * Rota de escrita ou ferramenta nova de venda, nota ou cobranca REPROVA aqui ate
 * alguem decidir: entra na lista de `packages/observability`, ou nas excecoes
 * abaixo, com o motivo.
 */

const ROUTES_DIR = fileURLToPath(new URL('./routes/', import.meta.url))
const TOOLS_DIR = fileURLToPath(new URL('../../../packages/agent/src/tools/', import.meta.url))

/** Pelo caminho, ou pelo arquivo: nem toda rota nova tera um nome obvio. */
const AREA_PATH =
  /sale|venda|nota|nfs|invoice|cobran|charge|fatura|assinatura|webhook|receber|receb|baixa|pagamento|payment|pix|boleto|orcamento/i
const AREA_FILES = [
  'assinatura.ts',
  'baixas.ts',
  'cobrancas.ts',
  'fiscal.ts',
  'focus-webhook.ts',
  'nfse.ts',
  'orcamentos.ts',
  'sales.ts',
  'webhooks.ts',
]

const ROUTES_THAT_DO_NOT_ALERT: Readonly<Record<string, string>> = {
  'PUT /empresa/credenciais-fiscais': 'configuracao: nenhuma nota foi pedida ainda',
  'PUT /taxas-de-recebimento': 'configuracao da tabela de tarifas',
  'POST /contas-a-pagar/:id/baixas': 'conta da propria loja, e nao cobranca de cliente',
  'POST /contas-a-receber': 'cadastro de um titulo: ninguem foi cobrado ainda',
  'PATCH /contas-a-receber/:id': 'edicao de um titulo',
  'POST /contas-a-receber/:id/cancelar': 'edicao de um titulo',
  'POST /orcamentos': 'orcamento ainda nao e venda',
  'PUT /orcamentos/:id': 'orcamento ainda nao e venda',
  'POST /orcamentos/:id/cancelar': 'orcamento ainda nao e venda',
  'POST /webhooks/whatsapp': 'conversa: a ferramenta do Buddy que falha avisa por si',
}

const TOOLS_THAT_DO_NOT_ALERT: Readonly<Record<string, string>> = {
  cancel_proposal: 'recusar nao grava nada',
  create_product: 'cadastro',
  update_product: 'cadastro',
  mark_product_deleted: 'cadastro',
  create_customer: 'cadastro',
  update_customer: 'cadastro',
  mark_customer_deleted: 'cadastro',
  create_payable: 'conta da propria loja',
  settle_payable: 'conta da propria loja',
  create_receivable: 'cadastro de um titulo: ninguem foi cobrado ainda',
  adjust_stock: 'estoque',
  create_appointment: 'agenda',
}

/** Responde a qualquer dependencia: aqui so se registra a rota, sem chama-la. */
const anyDependency: unknown = new Proxy(() => undefined, { get: () => anyDependency })

type WriteRoute = { readonly file: string; readonly route: string }

async function writeRoutesOf(file: string): Promise<readonly WriteRoute[]> {
  const { href } = new URL(file, new URL('./routes/', import.meta.url))
  const module = (await import(/* @vite-ignore */ href)) as Record<string, unknown>
  const app = Fastify({ logger: false })
  const found: WriteRoute[] = []
  app.addHook('onRoute', ({ method, url }) => {
    for (const verb of [method].flat()) {
      if (!['GET', 'HEAD', 'OPTIONS'].includes(verb)) found.push({ file, route: `${verb} ${url}` })
    }
  })
  for (const [name, register] of Object.entries(module)) {
    if (!/^register\w*Routes$/.test(name) || typeof register !== 'function') continue
    register(app, anyDependency)
  }
  await app.ready()
  await app.close()
  return found
}

let routes: readonly WriteRoute[]

beforeAll(async () => {
  const files = readdirSync(ROUTES_DIR).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
  routes = (await Promise.all(files.map(writeRoutesOf))).flat()
})

const unlisted = (found: readonly WriteRoute[]): readonly string[] =>
  found
    .filter(({ file, route }) => AREA_PATH.test(route) || AREA_FILES.includes(file))
    .map(({ route }) => route)
    .filter((route) => !(route in CRITICAL_ROUTES) && !(route in ROUTES_THAT_DO_NOT_ALERT))

describe('rotas', () => {
  it('toda escrita de venda, nota ou cobranca foi classificada', () => {
    expect(unlisted(routes)).toEqual([])
  })

  it('a lista e as excecoes so citam rota que existe, e nunca a mesma', () => {
    const existing = new Set(routes.map(({ route }) => route))
    const cited = [...Object.keys(CRITICAL_ROUTES), ...Object.keys(ROUTES_THAT_DO_NOT_ALERT)]
    expect(cited.filter((route) => !existing.has(route))).toEqual([])
    expect(new Set(cited).size).toBe(cited.length)
  })

  it('reprova a rota nova, pelo caminho ou pelo arquivo', () => {
    expect(
      unlisted([
        { file: 'recibos.ts', route: 'POST /vendas/:id/recibo' },
        { file: 'sales.ts', route: 'POST /balcao' },
        { file: 'crm.ts', route: 'POST /crm/cards' },
      ]),
    ).toEqual(['POST /vendas/:id/recibo', 'POST /balcao'])
  })
})

describe('ferramentas do Buddy', () => {
  /* As de leitura ficam em outro arquivo e nao gravam nada. */
  const tools = ['proposal-tools.ts', 'acceptance-tools.ts'].flatMap((file) =>
    [...readFileSync(`${TOOLS_DIR}${file}`, 'utf8').matchAll(/^ {6}id: '(\w+)'/gm)].map(
      (match) => match[1]!,
    ),
  )

  it('toda ferramenta que grava foi classificada, e a lista nao tem nome morto', () => {
    const classified = [...Object.keys(CRITICAL_TOOLS), ...Object.keys(TOOLS_THAT_DO_NOT_ALERT)]
    expect([...tools].sort()).toEqual(classified.sort())
  })
})
