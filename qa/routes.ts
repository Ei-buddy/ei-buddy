import { readdirSync } from 'node:fs'
import { join } from 'node:path'

/**
 * As telas do site, tiradas dos arquivos de rota do Next — NR-428. Uma lista
 * escrita a mao esqueceria justamente a tela nova.
 */
export const APP_FOLDER = join(__dirname, '../apps/web/src/app')

const ROUTE_FILE = /^(page|not-found)\.(tsx|ts|jsx|js)$/u
/** `(auth)` so agrupa arquivos: nao entra no endereco. */
const GROUP = /^\([^.()]+\)$/u
/** Pasta privada, slot paralelo e rota interceptada nao sao enderecos. */
const NOT_AN_ADDRESS = /^(_|@|\(\.)/u

export function routesOf(appFolder: string): string[] {
  const found: string[] = []
  const walk = (folder: string, segments: string[]): void => {
    const entries = readdirSync(folder, { withFileTypes: true })
    const kinds = entries.filter((e) => e.isFile()).map((e) => ROUTE_FILE.exec(e.name)?.[1])
    const address = (parts: string[]) => `/${parts.join('/')}`
    if (kinds.includes('page')) found.push(address(segments))
    /* Com um `[...resto]` ao lado, o "nao encontrada" e a tela que ele abre. */
    const hasCatchAll = entries.some((e) => e.isDirectory() && e.name.startsWith('[...'))
    if (kinds.includes('not-found') && !hasCatchAll) {
      found.push(address([...segments, 'not-found']))
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || NOT_AN_ADDRESS.test(entry.name)) continue
      walk(join(folder, entry.name), GROUP.test(entry.name) ? segments : [...segments, entry.name])
    }
  }
  walk(appFolder, [])
  return [...new Set(found)].sort()
}

export type Visitor = 'visitor' | 'owner' | 'super-admin'

const isUnder = (route: string, root: string): boolean =>
  route === root || route.startsWith(`${root}/`)

/** Quem abre a tela: a regra e a do endereco, e vale para a tela que ainda vai nascer. */
export function visitorOf(route: string): Visitor {
  if (isUnder(route, '/app/plataforma')) return 'super-admin'
  return isUnder(route, '/app') ? 'owner' : 'visitor'
}
