import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { parseEnv } from 'node:util'

/**
 * O que ficou gravado, direto do banco — FR-009 da spec 015: a tela pode dizer
 * "venda fechada" sem a venda existir. A consulta e so leitura: preparar dado e
 * pela api, e `openDatabase` fica para o que ela nao oferece.
 */
const ROOT = join(__dirname, '..')
const LOCAL_HOSTS = ['localhost', '127.0.0.1', '[::1]']

type Client = {
  unsafe: (text: string, values: string[]) => Promise<unknown[]>
  end: () => Promise<void>
}
type Connect = (url: string, options: object) => Client

/* O driver que o `packages/db` ja usa: nao ha dependencia nova na raiz. */
const connect = createRequire(join(ROOT, 'packages/db/package.json'))('postgres') as Connect

function databaseUrl(): string {
  const file = join(ROOT, '.env')
  const fromFile = existsSync(file) ? parseEnv(readFileSync(file, 'utf8')) : {}
  /* O papel de migracao enxerga todas as lojas; o da aplicacao exige a loja no contexto. */
  const url = process.env.DATABASE_MIGRATION_URL ?? fromFile.DATABASE_MIGRATION_URL
  if (!url) throw new Error('Falta DATABASE_MIGRATION_URL, no ambiente ou no .env.')
  if (!LOCAL_HOSTS.includes(new URL(url).hostname)) {
    throw new Error('A campanha só lê banco local, para nunca tocar em dado real.')
  }
  return url
}

/** Conexao que grava e trava linha, na mesma guarda de banco local. */
export const openDatabase = (options: object = {}): Client =>
  connect(databaseUrl(), { max: 1, ...options })

/** Uma consulta. Filtre sempre pela loja do teste: o banco guarda as das outras rodadas. */
export async function query<Row>(text: string, values: string[] = []): Promise<Row[]> {
  const client = connect(databaseUrl(), {
    max: 1,
    connection: { default_transaction_read_only: true },
  })
  try {
    return (await client.unsafe(text, values)) as Row[]
  } finally {
    await client.end()
  }
}
