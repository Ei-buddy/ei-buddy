import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

/**
 * O Fake WhatsApp (NR-418) e a queda simulada dos provedores (NR-422) nao entram
 * em imagem de deploy.
 *
 * Os Dockerfiles fazem `COPY . .` a partir da raiz, entao quem deixa as pastas de
 * fora e o `.dockerignore`. Que producao nao as importa sao as regras
 * `producao-nao-importa-fake` e `falha-simulada-*`, no `pnpm boundaries`.
 */

const RAIZ = fileURLToPath(new URL('../', import.meta.url))
const PASTAS_DE_TESTE = ['packages/whatsapp/src/fake-meta', 'packages/provider-faults/src']
const ler = (caminho) => readFileSync(`${RAIZ}${caminho}`, 'utf8')

test('as pastas de teste existem e estao no .dockerignore, sem excecao que as devolva', () => {
  const regras = ler('.dockerignore')
    .split(/\r?\n/)
    .map((linha) => linha.trim())
  for (const pasta of PASTAS_DE_TESTE) {
    assert.ok(existsSync(`${RAIZ}${pasta}/index.ts`), `${pasta} mudou de lugar`)
    assert.ok(regras.includes(pasta), pasta)
  }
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
