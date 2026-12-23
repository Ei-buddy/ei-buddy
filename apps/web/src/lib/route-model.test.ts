import { readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { routeModelFromFile, routeModelOf, SCREENS } from './route-model.js'

const APP = fileURLToPath(new URL('../app', import.meta.url))

const screensInFolders = readdirSync(APP, { recursive: true, encoding: 'utf8' })
  .map((file) => file.replaceAll('\\', '/'))
  .filter((file) => /(^|\/)page\.tsx$/.test(file))
  /* `[...resto]` so responde "nao encontrada": nao e tela, e o endereco nao e dito. */
  .filter((file) => !file.includes('[...'))
  .map((file) => routeModelFromFile(`/${file.replace(/\.tsx$/, '')}`))

describe('rota modelo', () => {
  it('a lista e exatamente a das telas que existem', () => {
    expect([...SCREENS].sort()).toEqual(screensInFolders.sort())
  })

  it.each([
    ['/', '/'],
    ['/login', '/login'],
    ['/app/clientes/3f0c1c52-5d0f-4c1e-9a55-0d6f6f3a1b01', '/app/clientes/:id'],
    ['/app/clientes/novo', '/app/clientes/novo'],
    ['/app/clientes/52998224725/editar/', '/app/clientes/:id/editar'],
    ['/app/maria-souza', undefined],
    ['/52998224725', undefined],
  ])('%s vira %s', (path, model) => {
    expect(routeModelOf(path)).toBe(model)
  })

  it.each([
    ['/app/vendas/[id]/comprovante/page', '/app/vendas/:id/comprovante'],
    ['/(auth)/login', '/login'],
    ['/api/admin/chamados/anexos/[id]/route', '/api/admin/chamados/anexos/:id'],
    ['/loja/[...slug]', '/loja/:slug'],
    ['/page', '/'],
  ])('o arquivo %s e a rota %s', (file, model) => {
    expect(routeModelFromFile(file)).toBe(model)
  })
})
