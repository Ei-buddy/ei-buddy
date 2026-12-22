import postgres from 'postgres'

/**
 * Conexao da aplicacao e verificacao de saude.
 *
 * Esta conexao esta **sujeita a RLS** — e a de `DATABASE_URL`, nao a de
 * migration. Quem le ou grava dado de negocio por ela precisa passar por
 * `withTenant`, senao a consulta falha por falta de `app.company_id`, que e o
 * comportamento desejado (RF-121).
 */

export type DatabaseHealth = {
  ok: boolean
  latencyMs: number
  version?: string
  error?: string
}

/**
 * O que toda conexao da aplicacao pede ao Postgres.
 *
 * **`plan_cache_mode` — NR-314.** O Postgres guarda o plano da consulta preparada
 * e o reaproveita na conexao. Com RLS, o texto da consulta e o mesmo para todas
 * as lojas, entao o plano feito para uma loja de 17 vendas atendia a de 100 mil:
 * o historico ia de 0,35 s para mais de SEIS MINUTOS, e dez pedidos assim
 * ocupavam as dez conexoes e paravam a api para todo mundo. Planejar a cada vez,
 * com a loja que esta pedindo, custa de um a tres milissegundos.
 *
 * **`statement_timeout`.** A rede embaixo disso: nenhuma tela espera meio
 * minuto, entao consulta que passa disso so prende a conexao. A migration tem a
 * conexao dela e nao tem este limite.
 *
 * **`jit` — NR-297.** O compilador se paga em consulta que roda por minutos; aqui
 * toda consulta e curta, e ele ligava por causa da ESTIMATIVA: o recorte de 100
 * mil vendas parecia ter 50 milhoes de linhas, e a compilacao demorava mais que a
 * consulta (1,1 s contra 0,35 s).
 */
export const CONFIGURACAO_DA_CONEXAO = {
  jit: 'off',
  plan_cache_mode: 'force_custom_plan',
  statement_timeout: 30_000,
}

let client: postgres.Sql | undefined

/** Cliente compartilhado. Criado na raiz de composicao, nunca dentro de um caso de uso. */
export function getClient(connectionString = process.env.DATABASE_URL): postgres.Sql {
  if (!connectionString) {
    throw new Error('DATABASE_URL nao definida. Rode `pnpm setup` ou copie .env.example para .env')
  }
  client ??= postgres(connectionString, {
    max: 10,
    onnotice: () => {},
    connection: CONFIGURACAO_DA_CONEXAO,
  })
  return client
}

export async function checkConnection(connectionString?: string): Promise<DatabaseHealth> {
  const startedAt = performance.now()
  try {
    const sql = getClient(connectionString)
    const rows = await sql<{ version: string }[]>`SELECT version() as version`
    const version = rows[0]?.version.split(' ').slice(0, 2).join(' ')
    return {
      ok: true,
      latencyMs: Math.round(performance.now() - startedAt),
      ...(version === undefined ? {} : { version }),
    }
  } catch (error) {
    return {
      ok: false,
      latencyMs: Math.round(performance.now() - startedAt),
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

export async function closeConnection(): Promise<void> {
  await client?.end({ timeout: 5 })
  client = undefined
}
