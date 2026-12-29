import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'
import { publishSourceMaps } from './source-maps.mjs'

const COMMIT = '0d7df3840d7df3840d7df3840d7df3840d7df384'
const CONFIGURED = {
  SENTRY_AUTH_TOKEN: 'token-de-teste',
  SENTRY_ORG: 'org',
  SENTRY_PROJECT: 'projeto',
  DEPLOY_TAG: COMMIT,
}

const WEB_FILES = [
  'apps/web/.next/static/chunks/0a.js',
  'apps/web/.next/static/chunks/0a.js.map',
  'apps/web/.next/static/chunks/0b.css.map',
  'apps/web/.next/server/chunks/ssr/_0c.js',
  'apps/web/.next/server/chunks/ssr/_0c.js.map',
  'apps/web/.next/standalone/apps/web/server.js',
  'apps/web/.next/standalone/apps/web/.next/server/chunks/ssr/_0c.js.map',
  'apps/web/.next/standalone/node_modules/x/index.js.map',
]
const ANDROID = 'apps/mobile/android/app/build/generated'
const APP_FILES = [
  `${ANDROID}/assets/react/release/index.android.bundle`,
  `${ANDROID}/sourcemaps/react/release/index.android.bundle.map`,
]

let root

function write(files) {
  for (const file of files) {
    mkdirSync(dirname(join(root, file)), { recursive: true })
    writeFileSync(join(root, file), '')
  }
}

const mapsLeft = () =>
  readdirSync(root, { recursive: true })
    .map(String)
    .filter((file) => file.endsWith('.map'))

/** Guarda o que seria enviado, e o que estava no disco na hora. */
function recorder({ fails = false } = {}) {
  const uploads = []
  const upload = (args, env) => {
    uploads.push({ args, env, files: readdirSync(args.directory, { recursive: true }).map(String) })
    if (fails) throw new Error('rede')
  }
  return { uploads, upload }
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'mapas-'))
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

test('com o token, envia com o nome que o evento traz e nao deixa mapa nenhum', () => {
  write(WEB_FILES)
  const { uploads, upload } = recorder()
  publishSourceMaps({ target: 'web', env: CONFIGURED, root, upload, log: () => undefined })

  assert.deepEqual(
    uploads.map(({ args }) => [args.urlPrefix, args.release]),
    [
      ['~/_next/static/', COMMIT],
      ['~/apps/web/.next/server/', COMMIT],
    ],
  )
  assert.ok(uploads[0].files.some((file) => file.endsWith('0a.js.map')))
  assert.deepEqual(mapsLeft(), [])
  assert.ok(existsSync(join(root, 'apps/web/.next/static/chunks/0a.js')))
})

test('sem o token, com ele pela metade ou sem rede, os mapas tambem somem', () => {
  const cases = [
    [{}, {}],
    [{ ...CONFIGURED, SENTRY_ORG: '' }, {}],
    [CONFIGURED, { fails: true }],
  ]
  for (const [env, options] of cases) {
    write(WEB_FILES)
    const { uploads, upload } = recorder(options)
    const lines = []
    publishSourceMaps({ target: 'web', env, root, upload, log: (line) => lines.push(line) })

    assert.deepEqual(mapsLeft(), [])
    assert.equal(uploads.length > 0, options.fails === true)
    assert.ok(!lines.join('\n').includes(CONFIGURED.SENTRY_AUTH_TOKEN))
  }
})

test('o app envia o par que o Gradle deixa em pastas separadas', () => {
  write(APP_FILES)
  const { uploads, upload } = recorder()
  publishSourceMaps({ target: 'android', env: CONFIGURED, root, upload, log: () => undefined })

  assert.equal(uploads.length, 1)
  assert.equal(uploads[0].args.urlPrefix, '~/')
  assert.deepEqual(uploads[0].files.sort(), ['index.android.bundle', 'index.android.bundle.map'])
  assert.deepEqual(mapsLeft(), [])
})
