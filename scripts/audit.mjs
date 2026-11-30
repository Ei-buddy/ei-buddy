#!/usr/bin/env node
/**
 * Auditoria de dependencias — RNF-029, bloqueante em severidade alta.
 *
 *   node scripts/audit.mjs
 *
 * **Por que nao e `pnpm audit`** (NR-244). O `pnpm audit` monta a arvore
 * inteira do monorepo e manda para o endpoint antigo do npm
 * (`/-/npm/v1/security/audits`). Com 18 projetos e ~1.600 versoes, o registry
 * deixou de responder a esse corpo: o passo esperava os 6 minutos do teto e
 * caia no "nao rodou" — que so avisava. Por semanas o gate passou verde sem ter
 * verificado nada, enquanto o lockfile juntava 1 aviso critico e 12 altos.
 *
 * Aqui a pergunta vai pelo endpoint em lote (`/-/npm/v1/security/advisories/bulk`),
 * o mesmo que o `npm audit` usa hoje: um JSON `{ pacote: [versoes] }`, montado
 * direto do `pnpm-lock.yaml`, sem arvore. Responde em menos de um segundo.
 *
 * **Tres desfechos, e eles nao se confundem:**
 *
 * - ACHADO alto/critico fora das excecoes → reprova, sempre.
 * - LIMPO → passa, com a contagem de moderadas e baixas no log.
 * - NAO RODOU (registry fora, resposta sem forma) → avisa no PR e REPROVA no
 *   push para dev/main e na execucao semanal (`AUDITORIA_ESTRITA=1`). O aviso
 *   sozinho foi o que deixou o gate cego sem ninguem notar; o vermelho na
 *   branch principal e o que faz alguem olhar. No PR continua aviso, para uma
 *   queda do npm nao travar todo merge do repo.
 *
 * **Excecoes com prazo.** `auditConfig.ignoreGhsas` do `pnpm-workspace.yaml`,
 * com o prazo no comentario da propria linha (`- GHSA-... # prazo 2027-01-31`).
 * Vencido o prazo, a excecao deixa de valer e o aviso volta a barrar — antes o
 * prazo era so texto, e a excecao do node-forge passou um mes vencida.
 *
 * **Sem laco de repeticao.** A versao anterior aprendeu que retentar por fora
 * de quem ja retenta estoura o `timeout-minutes` do job. Uma ida, com teto.
 */
import { readFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const raiz = join(dirname(fileURLToPath(import.meta.url)), '..')

/** Severidades que barram o PR — RNF-029. */
const BLOQUEIAM = ['critical', 'high']
const SEVERIDADES = ['critical', 'high', 'moderate', 'low', 'info']

const REGISTRY = 'https://registry.npmjs.org'
/** Teto da consulta. O endpoint responde em menos de 1s; 60s e folga para dia ruim. */
const TETO_MS = 60_000

/**
 * `{ pacote: Set<versao> }` a partir do texto do `pnpm-lock.yaml`.
 *
 * Le a secao `packages:` — uma entrada por versao resolvida, sem o sufixo de
 * peers que a `snapshots:` carrega. Entradas que nao sao versao de registry
 * (`link:`, `file:`, tarball por URL, git) ficam de fora: o banco de avisos do
 * npm nao fala delas.
 */
export function pacotesDoLockfile(texto) {
  const normal = texto.replace(/\r\n/g, '\n')
  const inicio = normal.indexOf('\npackages:\n')
  if (inicio === -1) return new Map()
  const resto = normal.slice(inicio + '\npackages:\n'.length)
  const fim = resto.search(/\n\S/)
  const secao = fim === -1 ? resto : resto.slice(0, fim)

  const pacotes = new Map()
  for (const m of secao.matchAll(/^ {2}'?(@?[^@'\s]+)@([^'():\s]+)'?:/gm)) {
    const [, nome, versao] = m
    if (!/^\d+\.\d+\.\d+/.test(versao)) continue
    if (!pacotes.has(nome)) pacotes.set(nome, new Set())
    pacotes.get(nome).add(versao)
  }
  return pacotes
}

/**
 * Excecoes: `Map<GHSA, prazo | null>` a partir do `pnpm-workspace.yaml`.
 *
 * So a lista `auditConfig.ignoreGhsas`. O prazo vem do comentario da linha
 * (`# prazo AAAA-MM-DD`); sem prazo, `null` — e excecao sem prazo nao vale,
 * porque a regra da RNF-029 e "so com prazo".
 */
export function excecoesDoWorkspace(texto) {
  const linhas = texto.replace(/\r\n/g, '\n').split('\n')
  const excecoes = new Map()
  let dentro = false
  for (const linha of linhas) {
    if (/^auditConfig:\s*$/.test(linha)) continue
    if (/^ {2}ignoreGhsas:\s*$/.test(linha)) {
      dentro = true
      continue
    }
    if (!dentro) continue
    if (/^\S/.test(linha) || /^ {2}\S/.test(linha)) break
    const m = linha.match(
      /^\s*-\s*'?(GHSA(?:-[0-9a-z]{4}){3})'?\s*(?:#.*?prazo\s+(\d{4}-\d{2}-\d{2}))?/,
    )
    if (m) excecoes.set(m[1], m[2] ?? null)
  }
  return excecoes
}

/** GHSA de um aviso do endpoint em lote — vem so na URL. */
export function ghsaDoAviso(aviso) {
  return String(aviso.url ?? '').match(/GHSA(?:-[0-9a-z]{4}){3}/)?.[0]
}

/**
 * Classifica a resposta do endpoint. `hoje` e `AAAA-MM-DD`.
 *
 * Devolve `undefined` quando a resposta nao tem a forma esperada — e isso e
 * "nao rodou", nunca "limpo".
 */
export function classificar(resposta, pacotes, excecoes, hoje) {
  if (resposta === null || typeof resposta !== 'object' || Array.isArray(resposta)) return undefined

  const contagem = Object.fromEntries(SEVERIDADES.map((s) => [s, 0]))
  const bloqueantes = []
  const ignorados = []
  const vencidos = []

  for (const [nome, avisos] of Object.entries(resposta)) {
    if (!Array.isArray(avisos)) return undefined
    for (const aviso of avisos) {
      const severidade = SEVERIDADES.includes(aviso.severity) ? aviso.severity : 'info'
      const ghsa = ghsaDoAviso(aviso)
      const item = {
        severidade,
        nome,
        ghsa,
        titulo: aviso.title ?? '',
        url: aviso.url ?? '',
        faixa: aviso.vulnerable_versions ?? '',
        versoes: [...(pacotes.get(nome) ?? [])].sort(),
      }

      if (ghsa !== undefined && excecoes.has(ghsa)) {
        const prazo = excecoes.get(ghsa)
        if (prazo !== null && prazo >= hoje) {
          ignorados.push({ ...item, prazo })
          continue
        }
        vencidos.push({ ...item, prazo })
      }

      contagem[severidade] += 1
      if (BLOQUEIAM.includes(severidade)) bloqueantes.push(item)
    }
  }

  return { contagem, bloqueantes, ignorados, vencidos }
}

async function consultar(pacotes) {
  const corpo = Object.fromEntries([...pacotes].map(([nome, versoes]) => [nome, [...versoes]]))
  const res = await fetch(`${REGISTRY}/-/npm/v1/security/advisories/bulk`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(corpo),
    signal: AbortSignal.timeout(TETO_MS),
  })
  if (!res.ok)
    throw new Error(`o registry respondeu ${res.status}: ${(await res.text()).slice(0, 300)}`)
  return res.json()
}

function lerArquivos() {
  return {
    lockfile: readFileSync(join(raiz, 'pnpm-lock.yaml'), 'utf8'),
    workspace: readFileSync(join(raiz, 'pnpm-workspace.yaml'), 'utf8'),
  }
}

function linhaDoAviso(a) {
  return (
    `  ${a.severidade.padEnd(8)} ${a.nome}@${a.versoes.join(',')} (${a.faixa}) — ${a.titulo}\n` +
    `           ${a.url}`
  )
}

/**
 * `deps` e parametro para os tres desfechos serem verificaveis sem rede —
 * sem isso, conferir a mensagem de "nao rodou" exigiria uma queda de verdade,
 * e ninguem conferiria.
 */
export async function main({
  ler = lerArquivos,
  perguntar = consultar,
  hoje = new Date().toISOString().slice(0, 10),
  estrita = process.env.AUDITORIA_ESTRITA === '1' || process.env.AUDITORIA_ESTRITA === 'true',
  log = console.log,
  erro = console.error,
} = {}) {
  const { lockfile, workspace } = ler()
  const pacotes = pacotesDoLockfile(lockfile)
  const excecoes = excecoesDoWorkspace(workspace)

  if (pacotes.size === 0) {
    erro('::error::Nenhum pacote lido do pnpm-lock.yaml — o formato mudou? Nada foi verificado.')
    return 1
  }

  let resultado
  let falha = ''
  try {
    resultado = classificar(await perguntar(pacotes), pacotes, excecoes, hoje)
    if (resultado === undefined) falha = 'a resposta do registry nao tem a forma esperada'
  } catch (e) {
    falha = e instanceof Error ? e.message : String(e)
  }

  if (resultado === undefined) {
    const nivel = estrita ? 'error' : 'warning'
    log(`::${nivel}::A auditoria NAO RODOU — ${falha}.`)
    log('')
    log('Isto NAO e uma vulnerabilidade: nenhum pacote foi reprovado, e nada foi')
    log('verificado. Em PR o passo so avisa, para uma queda do npm nao travar todo')
    log('merge; no push para dev/main e na execucao semanal ele REPROVA, porque um')
    log('gate que nao roda e nao reclama fica cego sem ninguem notar (NR-244).')
    log('Se persistir, confira https://status.npmjs.org.')
    return estrita ? 1 : 0
  }

  const { contagem, bloqueantes, ignorados, vencidos } = resultado
  const versoes = [...pacotes.values()].reduce((s, v) => s + v.size, 0)
  log(`Auditados ${pacotes.size} pacotes (${versoes} versoes) do pnpm-lock.yaml.`)

  for (const a of ignorados) {
    log(`Excecao ate ${a.prazo}: ${a.ghsa} (${a.severidade}, ${a.nome}) — ${a.titulo}`)
  }
  for (const a of vencidos) {
    const motivo = a.prazo === null ? 'sem prazo' : `prazo vencido em ${a.prazo}`
    erro(`::warning::Excecao ${a.ghsa} (${a.nome}) NAO vale: ${motivo}. O aviso conta de novo.`)
  }

  if (bloqueantes.length === 0) {
    log(
      `Auditoria OK — nenhuma vulnerabilidade alta ou critica. ` +
        `(moderada: ${contagem.moderate}, baixa: ${contagem.low})`,
    )
    return 0
  }

  erro(`\n::error::${bloqueantes.length} aviso(s) de severidade alta ou critica.\n`)
  for (const a of bloqueantes) erro(linhaDoAviso(a))
  erro(
    '\nRNF-029: severidade alta bloqueia. Suba a dependencia (override com teto no\n' +
      'pnpm-workspace.yaml se for transitiva), ou — so sem versao corrigida alcancavel —\n' +
      'registre a excecao em auditConfig.ignoreGhsas com `# prazo AAAA-MM-DD`.',
  )
  return 1
}

/* So executa quando chamado direto. Importar o arquivo — para conferir as
   funcoes de decisao — nao dispara auditoria nenhuma. */
if (
  process.argv[1] !== undefined &&
  basename(process.argv[1]) === basename(fileURLToPath(import.meta.url))
) {
  process.exit(await main())
}
