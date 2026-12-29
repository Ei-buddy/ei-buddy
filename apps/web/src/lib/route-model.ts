import { WEB_SCREENS } from '@na-regua/contracts/usage-catalog'

/**
 * A rota MODELO de uma tela (`/app/clientes/:id`) — spec 014, FR-003.
 *
 * E o que se pode dizer de "em que tela foi". A URL de verdade tem o id do
 * cliente, o que foi digitado na busca e, num endereco errado, qualquer coisa.
 *
 * A lista e escrita, e nao deduzida do que parece um id: endereco fora dela nao
 * vira rota nenhuma. Ela mora em `contracts`, porque a api so aceita evento de uso
 * destas telas (NR-412). `route-model.test.ts` a compara com as pastas de `src/app`.
 */
export const SCREENS: readonly string[] = WEB_SCREENS

const segmentsOf = (path: string): string[] => path.split('/').filter(Boolean)

function matches(screen: string, path: readonly string[]): boolean {
  const model = segmentsOf(screen)
  return (
    model.length === path.length &&
    model.every((segment, index) => segment.startsWith(':') || segment === path[index])
  )
}

/** `undefined` = nao e uma tela nossa, e o endereco nao pode ser dito. */
export function routeModelOf(pathname: string): string | undefined {
  const path = segmentsOf(pathname)
  const candidates = SCREENS.filter((screen) => matches(screen, path))
  /* `/app/clientes/novo` e uma tela, e nao o cliente de id "novo". */
  return candidates.find((screen) => !screen.includes(':')) ?? candidates[0]
}

/** O painel, onde so se chega com a conta aberta. */
export const isPanelPath = (pathname: string | null): boolean =>
  pathname === '/app' || pathname?.startsWith('/app/') === true

/**
 * O caminho do ARQUIVO da rota, como o Next o informa no servidor:
 * `/app/clientes/[id]/page` ou `/(auth)/login` viram a mesma rota modelo.
 */
export function routeModelFromFile(routePath: string): string {
  const segments = segmentsOf(routePath.replace(/\/(page|route)$/, ''))
    .filter((segment) => !/^\(.*\)$/.test(segment))
    .map((segment) => segment.replace(/^\[+(\.{3})?(.+?)\]+$/, ':$2'))
  return `/${segments.join('/')}`
}
