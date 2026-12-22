/**
 * Os mapas de codigo: do build para o Sentry, e nunca para a imagem — NR-403.
 *
 * O mapa leva o codigo minificado de volta ao original. O Sentry precisa dele
 * para mostrar a linha certa; quem abre o site, nao. Por isso ele e enviado e
 * APAGADO aqui, na mesma camada do build, e a imagem final copia o que sobrou.
 *
 *   node scripts/source-maps.mjs web       depois do `next build`
 *   node scripts/source-maps.mjs android   depois do Gradle
 *
 * Envia so com SENTRY_AUTH_TOKEN, SENTRY_ORG, SENTRY_PROJECT e DEPLOY_TAG. Envio
 * que falha vira aviso, e nao derruba o deploy: sem mapa o erro ainda chega, so
 * que com o codigo minificado. Mapa que SOBRA derruba.
 */
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const REQUIRED = ['SENTRY_AUTH_TOKEN', 'SENTRY_ORG', 'SENTRY_PROJECT', 'DEPLOY_TAG']
/** A regiao da Uniao Europeia, a mesma que o envio de erros exige. */
const SENTRY_EU = 'https://de.sentry.io'
const UPLOAD_TIMEOUT_MS = 5 * 60_000

const GRADLE = 'apps/mobile/android/app/build/generated'
const ANDROID_BUNDLE = 'index.android.bundle'

/**
 * O endereco de cada pasta e o nome que `packages/observability` da ao arquivo no
 * evento (`stack-frames.ts`, `PUBLISHED_FILES`), com `~` no lugar do dominio. A
 * barra no fim e obrigatoria: o CLI so junta as duas partes.
 */
const TARGETS = {
  web: {
    app: 'apps/web',
    cleanup: ['apps/web/.next'],
    sources: [
      { directory: 'apps/web/.next/static', urlPrefix: '~/_next/static/' },
      { directory: 'apps/web/.next/server', urlPrefix: '~/apps/web/.next/server/' },
    ],
  },
  android: {
    app: 'apps/mobile',
    cleanup: [GRADLE],
    /* O CLI procura o mapa ao lado do arquivo, e o Gradle os separa. */
    pair: [
      `${GRADLE}/assets/react/release/${ANDROID_BUNDLE}`,
      `${GRADLE}/sourcemaps/react/release/${ANDROID_BUNDLE}.map`,
    ],
    sources: [{ urlPrefix: '~/', ext: '.bundle' }],
  },
}

function findMaps(directory) {
  if (!existsSync(directory)) return []
  return readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.map'))
    .map((entry) => join(entry.parentPath, entry.name))
}

function uploadWithCli({ app, root, directory, urlPrefix, ext, release }, env) {
  const cli = resolve(root, app, 'node_modules/@sentry/cli')
  const { bin } = JSON.parse(readFileSync(join(cli, 'package.json'), 'utf8'))
  const args = [
    join(cli, typeof bin === 'string' ? bin : bin.sentry),
    'sourcemap',
    'upload',
    `${env.SENTRY_ORG}/${env.SENTRY_PROJECT}`,
    directory,
    ...['--release', release, '--url-prefix', urlPrefix, '--no-rewrite'],
    ...(ext === undefined ? [] : ['--ext', ext]),
  ]
  execFileSync(process.execPath, args, {
    stdio: 'inherit',
    timeout: UPLOAD_TIMEOUT_MS,
    env: {
      SENTRY_URL: SENTRY_EU,
      ...env,
      SENTRY_CLI_NO_TELEMETRY: '1',
      SENTRY_CLI_NO_UPDATE_CHECK: '1',
    },
  })
}

function stagePair(root, pair) {
  const staging = mkdtempSync(join(tmpdir(), 'par-'))
  for (const file of pair) copyFileSync(join(root, file), join(staging, file.split('/').at(-1)))
  return staging
}

function sendAll({ config, env, root, upload }) {
  const staging = config.pair === undefined ? undefined : stagePair(root, config.pair)
  try {
    for (const { directory, ...source } of config.sources) {
      const from = staging ?? join(root, directory)
      upload({ app: config.app, root, ...source, directory: from, release: env.DEPLOY_TAG }, env)
    }
  } finally {
    if (staging !== undefined) rmSync(staging, { recursive: true, force: true })
  }
}

export function publishSourceMaps({ target, env, root = ROOT, upload = uploadWithCli, log }) {
  const config = TARGETS[target]
  if (config === undefined) throw new Error(`alvo desconhecido: ${target}`)

  const missing = REQUIRED.filter((name) => !env[name])
  try {
    if (missing.length > 0) log(`Mapas de codigo nao enviados: falta ${missing.join(', ')}.`)
    else sendAll({ config, env, root, upload })
  } catch {
    log('::warning::O envio dos mapas de codigo falhou. O erro chega ao Sentry minificado.')
  }

  const directories = config.cleanup.map((directory) => join(root, directory))
  const maps = directories.flatMap(findMaps)
  for (const map of maps) rmSync(map)
  const left = directories.flatMap(findMaps)
  if (left.length > 0) throw new Error(`mapa de codigo sobrou no build: ${left[0]}`)
  log(`Mapas de codigo apagados do build: ${maps.length}.`)
}

const isMain = import.meta.url === pathToFileURL(process.argv[1] ?? '').href
if (isMain) publishSourceMaps({ target: process.argv[2], env: process.env, log: console.log })
