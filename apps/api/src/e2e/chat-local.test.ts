import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { migrate } from '@na-regua/db'
import type { ChatShop, ChatState } from '@na-regua/whatsapp/fake-meta/chat'
import { Client } from 'pg'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { startLocalChat, type LocalChat } from '../local-chat/start-local-chat.js'
import { nextSecond } from './next-second.js'

/**
 * O chat local do comando à resposta na tela — NR-420, spec 015 FR-005 e FR-006.
 *
 * Fala com ele por HTTP, como a página. Fora o Fake e o modelo dublê, tudo é o de
 * produção, e o efeito é conferido no banco.
 *
 * Sem `DATABASE_URL` a suíte é pulada.
 */

const DATABASE_URL = process.env.DATABASE_URL
const MIGRATION_URL = process.env.DATABASE_MIGRATION_URL ?? DATABASE_URL
const KEY = 'chave-que-nao-pode-aparecer'

/**
 * O papel do banco da suíte é superusuário, ignora a RLS, e o chat recusa subir
 * com ele. Aqui ele só cria o papel comum e confere o que ficou gravado.
 */
const APP_ROLE = 'naregua_chat_test'

async function grantAppRole(admin: Client): Promise<string> {
  await admin.query(`
    DO $$ BEGIN
      CREATE ROLE ${APP_ROLE} LOGIN PASSWORD '${APP_ROLE}';
    EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL;
    END $$;
    GRANT USAGE ON SCHEMA public TO ${APP_ROLE};
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${APP_ROLE};
    GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${APP_ROLE};
  `)
  const url = new URL(DATABASE_URL!)
  url.username = APP_ROLE
  url.password = APP_ROLE
  return url.toString()
}

/** O processo carrega a api inteira, e a máquina da CI é lenta. */
const COMMAND_TIMEOUT_MS = 120_000

/** O comando como a pessoa o roda. Só para os casos em que ele sai sozinho. */
async function runCommand(overrides: Record<string, string>) {
  const child = spawn(
    process.execPath,
    ['--import', 'tsx', 'src/local-chat/main.ts', '--porta=4929'],
    {
      env: { ...process.env, ...overrides },
    },
  )
  let output = ''
  child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString('utf8')))
  child.stderr.on('data', (chunk: Buffer) => (output += chunk.toString('utf8')))
  const [code] = (await once(child, 'exit')) as [number | null]
  return { code, output }
}

describe.skipIf(!DATABASE_URL)('chat local — NR-420', () => {
  const admin = new Client({ connectionString: DATABASE_URL })
  let folder: string
  let chat: LocalChat
  let shop: ChatShop
  /** Do ambiente só sobra o que o chat troca; o resto volta no fim. */
  const environment = { ...process.env }

  const start = () =>
    startLocalChat({
      model: 'double',
      shopsFile: join(folder, 'lojas.json'),
    })

  async function command<T>(path: string, body: unknown = {}): Promise<T> {
    const response = await fetch(`${chat.url}/api/${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: chat.url },
      body: JSON.stringify(body),
    })
    expect(response.ok, path).toBe(true)
    return (await response.json()) as T
  }

  async function readState(): Promise<ChatState> {
    const abort = new AbortController()
    const response = await fetch(`${chat.url}/api/state`, { signal: abort.signal })
    const reader = response.body!.getReader()
    let received = ''
    while (!received.includes('\n\n')) {
      received += Buffer.from((await reader.read()).value ?? []).toString('utf8')
    }
    abort.abort()
    return JSON.parse(received.slice('data: '.length)) as ChatState
  }

  const entries = async () => (await readState()).conversations[shop.phone]?.entries ?? []
  const replies = async () =>
    (await entries())
      .filter(({ kind }) => kind === 'buddy')
      .map(({ text }) => text.replaceAll('\u00a0', ' '))

  /** Espera a api responder a tudo o que já foi mandado. */
  async function settled(count: number) {
    return vi.waitFor(
      async () => {
        const list = await entries()
        expect(list.length).toBeGreaterThanOrEqual(count)
        expect(list.some((entry) => entry.kind === 'owner' && entry.delivery === 'sending')).toBe(
          false,
        )
        return list
      },
      { timeout: 20_000, interval: 100 },
    )
  }

  const say = async (text: string) => {
    const before = (await entries()).length
    await command('messages', { phone: shop.phone, text })
    await settled(before + 2)
    return (await replies()).at(-1)
  }

  const productsNamed = async (description: string) => {
    const { rows } = await admin.query(
      `SELECT p.id FROM products p JOIN companies c ON c.id = p.company_id
       WHERE c.legal_name = $1 AND p.description = $2`,
      [shop.name, description],
    )
    return rows
  }

  beforeAll(async () => {
    folder = await mkdtemp(join(tmpdir(), 'chat-local-'))
    Object.assign(process.env, {
      API_URL: process.env.API_URL ?? 'http://localhost:3333',
      JWT_SECRET: process.env.JWT_SECRET ?? 'segredo-que-o-e2e-nao-usa',
      REDIS_URL: process.env.REDIS_URL ?? 'redis://localhost:6379',
      OPENAI_API_KEY: KEY,
    })
    await migrate(MIGRATION_URL!)
    await admin.connect()
    process.env.DATABASE_URL = await grantAppRole(admin)
    chat = await start()
    ;({ shop } = await command<{ shop: ChatShop }>('shops/create'))
  }, 90_000)

  afterAll(async () => {
    await chat?.stop()
    await admin.end()
    for (const name of Object.keys(process.env)) {
      if (!(name in environment)) delete process.env[name]
    }
    Object.assign(process.env, environment)
    await rm(folder, { recursive: true, force: true })
  })

  it('usa o dublê mesmo com chave no ambiente, e a chave nao aparece', async () => {
    const state = await readState()

    expect(chat.model).toBe('double')
    expect(state.model).toMatchObject({ kind: 'double' })
    expect(state.model.phrases.length).toBeGreaterThan(0)
    expect(process.env.OPENAI_API_KEY).toBe('')
    expect(JSON.stringify(state)).not.toContain(KEY)
  })

  it('a loja criada responde pelo estoque, e continua na lista depois', async () => {
    expect(await say('quanto tenho de café?')).toBe('café em grãos: 7 un. no estoque, a R$ 25,00.')

    expect((await readState()).shops).toMatchObject([{ phone: shop.phone, name: shop.name }])
    expect(JSON.parse(await readFile(join(folder, 'lojas.json'), 'utf8'))).toHaveLength(1)
    expect(await command('shops/find', { phone: shop.phone })).toMatchObject({
      shop: { name: shop.name, ownerName: 'Dona de Teste' },
    })
  })

  it('grava so depois do aceite, e a duplicata do aceite nao grava de novo', async () => {
    expect(await say('cadastra caneca, custo 20, vende a 49,90')).toContain('Posso?')
    expect(await productsNamed('caneca')).toHaveLength(0)

    await nextSecond()
    expect(await say('pode')).toContain('Pronto')
    const accepted = (await entries()).filter(({ kind }) => kind === 'owner').at(-1)
    const count = (await entries()).length
    await command('messages/redeliver', { phone: shop.phone, messageId: accepted!.id })
    await settled(count + 1)

    expect((await entries()).at(-1)?.text).toContain('nenhuma resposta nova')
    expect(await productsNamed('caneca')).toHaveLength(1)
  })

  it('atraso: avisa e não age; queda: responde na reentrega depois da volta', async () => {
    const before = [
      ...(await replies()),
      'Fiquei sem conexão e um pedido seu ficou sem resposta. Se ainda precisar, mande de novo.',
    ]
    let count = (await entries()).length
    await command('messages', { phone: shop.phone, text: 'quem me deve?', delayMinutes: 5 })
    await settled(count + 2)
    expect(await replies()).toEqual(before)

    await command('meta/outage', { value: true })
    count = (await entries()).length
    await command('messages', { phone: shop.phone, text: 'contas a pagar' })
    const failed = (await settled(count + 2)).filter(({ kind }) => kind === 'owner').at(-1)
    expect(failed).toMatchObject({ delivery: 'failed' })

    await command('meta/outage', { value: false })
    await command('messages/redeliver', { phone: shop.phone, messageId: failed!.id })
    await settled(count + 4)
    expect((await replies()).slice(before.length)).toEqual(['A pagar em aberto: R$ 0,00.'])
  })

  it('o dublê nao grava custo de IA', async () => {
    const { rows } = await admin.query<{ total: string }>(
      `SELECT count(*) AS total FROM ai_turns t JOIN companies c ON c.id = t.company_id
       WHERE c.legal_name = $1`,
      [shop.name],
    )
    expect(rows[0]?.total).toBe('0')
  })

  it(
    'papel que ignora a RLS: recusa como a api',
    async () => {
      /* Processo de verdade: a composição desta suíte já leu o ambiente. */
      const { code, output } = await runCommand({ DATABASE_URL: DATABASE_URL! })
      expect(code).toBe(1)
      expect(output).toMatch(/IGNORA as politicas de RLS/)
    },
    COMMAND_TIMEOUT_MS,
  )

  it(
    'banco fora do ar: diz o comando que resolve, sem pilha de erro',
    async () => {
      const { code, output } = await runCommand({
        DATABASE_URL: 'postgresql://app:segredo@127.0.0.1:1/banco',
      })
      expect(code).toBe(1)
      expect(output).toContain('pnpm infra:up')
      expect(output).not.toMatch(/segredo|^\s+at /m)
    },
    COMMAND_TIMEOUT_MS,
  )

  it('porta ocupada: diz qual e o que fazer', async () => {
    await expect(
      startLocalChat({
        model: 'double',
        shopsFile: join(folder, 'outras.json'),
        port: Number(new URL(chat.url).port),
      }),
    ).rejects.toThrow(/já está em uso.*--porta/)
  })
})
