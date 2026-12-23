import { Text } from 'react-native'
import { router } from 'expo-router'
import { userEvent } from '@testing-library/react-native'
import { act, renderRouter, screen } from 'expo-router/testing-library'
import type { ComponentType } from 'react'
import { abrirSessao } from '@/lib/session'

/** Onde a tela pode levar: basta saber que chegou. */
const Destination = (name: string) =>
  function DestinationScreen() {
    return <Text>{`Destino: ${name}`}</Text>
  }

/**
 * Abre UMA tela no roteador de verdade do expo-router.
 *
 * `destinations` sao as rotas para onde o teste espera que ela navegue;
 * `params` vira a query da rota, como `?ean=...`.
 */
export async function renderScreen(
  route: string,
  Screen: ComponentType,
  {
    destinations = [],
    params = '',
    layout,
  }: { destinations?: string[]; params?: string; layout?: ComponentType } = {},
) {
  const routes: Record<string, ComponentType> = {
    index: Destination('index'),
    [route]: Screen,
  }
  /* O layout raiz de verdade, quando o teste depende do que so ele faz. */
  if (layout !== undefined) routes._layout = layout
  for (const name of destinations) routes[name] = Destination(name)

  /* Comeca no `index` e empurra a tela, para ela ter para onde voltar
     (`router.back`). O `act` espera o que a tela carrega ao abrir. */
  renderRouter(routes)
  await act(async () => router.push(`/${route}${params}`))

  /* O relogio do roteador e falso: o toque precisa avanca-lo. */
  const user = userEvent.setup({ advanceTimers: (ms) => void jest.advanceTimersByTime(ms) })

  return { user, screen }
}

/** Quem ja entrou. Os dados sao inventados. */
export async function signIn(): Promise<void> {
  await abrirSessao(
    {
      userId: 'user-1',
      nome: 'Dona Teste',
      empresa: 'Mercearia Teste',
      empresaId: 'company-1',
      lojas: [{ companyId: 'company-1', companyName: 'Mercearia Teste', role: 'owner' }],
    },
    'token-de-teste',
  )
}

/** O que o cabecalho pede em toda tela que mostra o sino. */
export const HEADER_ROUTES = {
  'GET /produtos/resumo': { status: 200, body: { belowMinimum: 0, outOfStock: 0 } },
  'GET /contas-a-pagar': { status: 200, body: { temVencidas: false, grupos: [] } },
  'GET /suporte/chamados': { status: 200, body: { unread: 0 } },
  'GET /clientes': { status: 200, body: { total: 0, customers: [] } },
  'GET /conexoes/pendentes': { status: 200, body: { count: 0 } },
}
