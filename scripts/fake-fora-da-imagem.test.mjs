import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

/**
 * O Fake WhatsApp nao entra em imagem de deploy — NR-318.
 *
 * Os Dockerfiles fazem `COPY . .` a partir da raiz, entao quem deixa a pasta de
 * fora e o `.dockerignore`. Que producao nao a importa e a regra
 * `producao-nao-importa-fake`, no `pnpm boundaries`.
 */

const RAIZ = fileURLToPath(new URL('../', import.meta.url))
const PASTA_DO_FAKE = 'packages/whatsapp/src/fake-meta'
const ler = (caminho) => readFileSync(`${RAIZ}${caminho}`, 'utf8')

test('a pasta do Fake existe e esta no .dockerignore, sem excecao que a devolva', () => {
  assert.ok(existsSync(`${RAIZ}${PASTA_DO_FAKE}/index.ts`), 'a pasta mudou de lugar')

  const regras = ler('.dockerignore')
    .split(/\r?\n/)
    .map((linha) => linha.trim())
  assert.ok(regras.includes(PASTA_DO_FAKE))
  assert.deepEqual(
    regras.filter((regra) => regra.startsWith('!')),
    [],
  )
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
