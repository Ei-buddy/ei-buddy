import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

/**
 * O Fake WhatsApp nao entra em imagem de deploy — NR-418.
 *
 * Os Dockerfiles fazem `COPY . .` a partir da raiz, entao quem deixa a pasta de
 * fora e o `.dockerignore`. Que producao nao a importa e a regra
 * `producao-nao-importa-fake`, no `pnpm boundaries`.
 */

const RAIZ = fileURLToPath(new URL('../', import.meta.url))
const PASTA_DO_FAKE = 'packages/whatsapp/src/fake-meta'
/** O chat local (NR-420): a tela mora na pasta do Fake, e o comando nesta. */
const PASTA_DO_CHAT = 'apps/api/src/local-chat'
const ler = (caminho) => readFileSync(`${RAIZ}${caminho}`, 'utf8')

test('as pastas do Fake e do chat existem e estao no .dockerignore, sem excecao que as devolva', () => {
  assert.ok(existsSync(`${RAIZ}${PASTA_DO_FAKE}/index.ts`), 'a pasta mudou de lugar')
  assert.ok(existsSync(`${RAIZ}${PASTA_DO_FAKE}/chat/page/index.html`), 'a tela mudou de lugar')
  assert.ok(existsSync(`${RAIZ}${PASTA_DO_CHAT}/main.ts`), 'a pasta do chat mudou de lugar')

  const regras = ler('.dockerignore')
    .split(/\r?\n/)
    .map((linha) => linha.trim())
  assert.ok(regras.includes(PASTA_DO_FAKE))
  assert.ok(regras.includes(PASTA_DO_CHAT))
  assert.deepEqual(
    regras.filter((regra) => regra.startsWith('!')),
    [],
  )
})

test('so a pasta do chat chama o chat, e nenhuma imagem o executa', () => {
  const { scripts } = JSON.parse(ler('apps/api/package.json'))
  const queUsam = Object.keys(scripts).filter((nome) => scripts[nome].includes('local-chat'))
  assert.deepEqual(queUsam, ['chat:local'])

  for (const app of ['api', 'web', 'worker']) {
    assert.doesNotMatch(ler(`apps/${app}/Dockerfile`), /chat:local|local-chat|fake-meta/, app)
  }
  assert.doesNotMatch(ler('infra/docker-compose.prod.yml'), /chat:local|local-chat|fake-meta/)
})

test('toda imagem usa esse .dockerignore', () => {
  /* `Dockerfile.dockerignore` ao lado do Dockerfile valeria no lugar do da raiz. */
  const comDockerfile = readdirSync(`${RAIZ}apps`).filter((app) =>
    existsSync(`${RAIZ}apps/${app}/Dockerfile`),
  )
  assert.ok(comDockerfile.length > 0)
  for (const app of comDockerfile) {
    assert.ok(!existsSync(`${RAIZ}apps/${app}/Dockerfile.dockerignore`), app)
  }

  const contextos = [...ler('infra/docker-compose.prod.yml').matchAll(/^\s+context:\s*(\S+)/gm)]
  assert.equal(contextos.length, comDockerfile.length)
  for (const [, contexto] of contextos) assert.equal(contexto, '..')
})
