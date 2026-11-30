/**
 * Testes do gate de auditoria — NR-244.
 *
 *   node --test scripts/audit.test.mjs
 *
 * Roda no job "Auditoria de dependencias" antes da auditoria em si: o gate
 * passou semanas verde sem verificar nada, e o que se aprendeu foi que a
 * DECISAO (achado, limpo, nao rodou, excecao vencida) precisa ser conferida
 * sem depender da rede.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { classificar, excecoesDoWorkspace, ghsaDoAviso, main, pacotesDoLockfile } from './audit.mjs'

const LOCK = `lockfileVersion: '9.0'

importers:

  .:
    devDependencies:
      vitest:
        specifier: ^4.1.12
        version: 4.1.12

packages:

  '@hono/node-server@2.1.11':
    resolution: {integrity: sha512-x}

  next@16.4.6:
    resolution: {integrity: sha512-y}

  zod@3.25.76:
    resolution: {integrity: sha512-z}

  zod@4.6.7:
    resolution: {integrity: sha512-w}

  meu-pacote@file:packages/x:
    resolution: {directory: packages/x}

snapshots:

  next@16.4.6(react@19.2.9):
    dependencies:
      react: 19.2.9
`

const WORKSPACE = `packages:
  - 'apps/*'
auditConfig:
  ignoreGhsas:
    # comentario longo
    # em varias linhas
    - GHSA-qr28-fpjm-wq7f # prazo 2027-02-28
    - GHSA-aaaa-bbbb-cccc
    - 'GHSA-dddd-eeee-ffff' # prazo 2026-01-01
outra: 1
`

const aviso = (ghsa, severity, title = 't') => ({
  url: `https://github.com/advisories/${ghsa}`,
  severity,
  title,
  vulnerable_versions: '<1',
})

test('le as versoes da secao packages, sem peers e sem entradas locais', () => {
  const p = pacotesDoLockfile(LOCK)
  assert.deepEqual([...p.keys()].sort(), ['@hono/node-server', 'next', 'zod'])
  assert.deepEqual([...p.get('zod')].sort(), ['3.25.76', '4.6.7'])
  assert.deepEqual([...p.get('@hono/node-server')], ['2.1.11'])
})

test('le o lockfile de verdade do repo', () => {
  const p = pacotesDoLockfile(readFileSync(new URL('../pnpm-lock.yaml', import.meta.url), 'utf8'))
  assert.ok(p.size > 500, `so ${p.size} pacotes — o formato do lockfile mudou?`)
  assert.ok(p.has('next'))
})

test('le as excecoes com prazo, e sem prazo vira null', () => {
  const e = excecoesDoWorkspace(WORKSPACE)
  assert.deepEqual(Object.fromEntries(e), {
    'GHSA-qr28-fpjm-wq7f': '2027-02-28',
    'GHSA-aaaa-bbbb-cccc': null,
    'GHSA-dddd-eeee-ffff': '2026-01-01',
  })
})

test('as excecoes do pnpm-workspace.yaml de verdade tem prazo', () => {
  const e = excecoesDoWorkspace(
    readFileSync(new URL('../pnpm-workspace.yaml', import.meta.url), 'utf8'),
  )
  for (const [ghsa, prazo] of e) assert.notEqual(prazo, null, `${ghsa} esta sem prazo`)
})

test('tira o GHSA da URL do aviso', () => {
  assert.equal(ghsaDoAviso(aviso('GHSA-mrhx-c7xc-m3w5', 'high')), 'GHSA-mrhx-c7xc-m3w5')
  assert.equal(ghsaDoAviso({ url: 'https://exemplo' }), undefined)
})

test('alto e critico bloqueiam; moderado e baixo so contam', () => {
  const p = pacotesDoLockfile(LOCK)
  const r = classificar(
    {
      zod: [aviso('GHSA-mrhx-c7xc-m3w5', 'high')],
      next: [aviso('GHSA-1111-2222-3333', 'moderate'), aviso('GHSA-4444-5555-6666', 'low')],
    },
    p,
    new Map(),
    '2026-11-30',
  )
  assert.equal(r.bloqueantes.length, 1)
  assert.equal(r.bloqueantes[0].nome, 'zod')
  assert.deepEqual(r.bloqueantes[0].versoes, ['3.25.76', '4.6.7'])
  assert.equal(r.contagem.moderate, 1)
  assert.equal(r.contagem.low, 1)
})

test('excecao no prazo nao bloqueia; vencida ou sem prazo volta a bloquear', () => {
  const e = excecoesDoWorkspace(WORKSPACE)
  const r = classificar(
    {
      next: [
        aviso('GHSA-qr28-fpjm-wq7f', 'high'),
        aviso('GHSA-aaaa-bbbb-cccc', 'critical'),
        aviso('GHSA-dddd-eeee-ffff', 'high'),
      ],
    },
    pacotesDoLockfile(LOCK),
    e,
    '2026-11-30',
  )
  assert.deepEqual(
    r.ignorados.map((a) => a.ghsa),
    ['GHSA-qr28-fpjm-wq7f'],
  )
  assert.deepEqual(r.bloqueantes.map((a) => a.ghsa).sort(), [
    'GHSA-aaaa-bbbb-cccc',
    'GHSA-dddd-eeee-ffff',
  ])
  assert.equal(r.vencidos.length, 2)
})

test('o ultimo dia do prazo ainda vale', () => {
  const r = classificar(
    { next: [aviso('GHSA-qr28-fpjm-wq7f', 'high')] },
    pacotesDoLockfile(LOCK),
    excecoesDoWorkspace(WORKSPACE),
    '2027-02-28',
  )
  assert.equal(r.bloqueantes.length, 0)
  const depois = classificar(
    { next: [aviso('GHSA-qr28-fpjm-wq7f', 'high')] },
    pacotesDoLockfile(LOCK),
    excecoesDoWorkspace(WORKSPACE),
    '2027-03-01',
  )
  assert.equal(depois.bloqueantes.length, 1)
})

test('resposta sem forma e "nao rodou", nunca "limpo"', () => {
  const p = pacotesDoLockfile(LOCK)
  assert.equal(classificar(null, p, new Map(), '2026-11-30'), undefined)
  assert.equal(classificar([], p, new Map(), '2026-11-30'), undefined)
  assert.equal(classificar({ error: 'x' }, p, new Map(), '2026-11-30'), undefined)
  assert.deepEqual(classificar({}, p, new Map(), '2026-11-30').bloqueantes, [])
})

/** `main` com tudo injetado; devolve o codigo e o que foi escrito. */
async function rodar(opcoes) {
  const saida = []
  const codigo = await main({
    ler: () => ({ lockfile: LOCK, workspace: WORKSPACE }),
    hoje: '2026-11-30',
    estrita: false,
    log: (l) => saida.push(l),
    erro: (l) => saida.push(l),
    ...opcoes,
  })
  return { codigo, texto: saida.join('\n') }
}

test('main: limpo passa', async () => {
  const r = await rodar({ perguntar: async () => ({}) })
  assert.equal(r.codigo, 0)
  assert.match(r.texto, /Auditoria OK/)
  assert.match(r.texto, /Auditados 3 pacotes \(4 versoes\)/)
})

test('main: achado alto reprova e diz qual', async () => {
  const r = await rodar({
    perguntar: async () => ({ zod: [aviso('GHSA-mrhx-c7xc-m3w5', 'high', 'Zod memoria')] }),
  })
  assert.equal(r.codigo, 1)
  assert.match(r.texto, /zod@3\.25\.76,4\.6\.7/)
  assert.match(r.texto, /Zod memoria/)
})

test('main: excecao no prazo passa e aparece no log', async () => {
  const r = await rodar({
    perguntar: async () => ({ next: [aviso('GHSA-qr28-fpjm-wq7f', 'high')] }),
  })
  assert.equal(r.codigo, 0)
  assert.match(r.texto, /Excecao ate 2027-02-28: GHSA-qr28-fpjm-wq7f/)
})

test('main: nao rodou avisa no PR e reprova no modo estrito', async () => {
  const caiu = async () => {
    throw new Error('fetch failed')
  }
  const pr = await rodar({ perguntar: caiu })
  assert.equal(pr.codigo, 0)
  assert.match(pr.texto, /::warning::A auditoria NAO RODOU — fetch failed/)

  const push = await rodar({ perguntar: caiu, estrita: true })
  assert.equal(push.codigo, 1)
  assert.match(push.texto, /::error::A auditoria NAO RODOU/)
})

test('main: resposta sem forma tambem e nao rodou', async () => {
  const r = await rodar({ perguntar: async () => ['x'], estrita: true })
  assert.equal(r.codigo, 1)
  assert.match(r.texto, /nao tem a forma esperada/)
})

test('main: lockfile ilegivel reprova', async () => {
  const r = await rodar({
    ler: () => ({ lockfile: 'nada', workspace: WORKSPACE }),
    perguntar: async () => ({}),
  })
  assert.equal(r.codigo, 1)
  assert.match(r.texto, /Nenhum pacote lido/)
})
