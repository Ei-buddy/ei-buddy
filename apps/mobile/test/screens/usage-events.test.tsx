import AsyncStorage from '@react-native-async-storage/async-storage'
import {
  anonymousUsageEventInputSchema,
  MAX_USAGE_EVENTS_PER_BATCH,
  usageEventBatchInputSchema,
  usageEventInputSchema,
  type UsageEventInput,
} from '@na-regua/contracts'
import { act } from '@testing-library/react-native'
import { AppState } from 'react-native'
import LayoutRaiz from '../../app/_layout'
import Assistente from '../../app/(app)/assistente'
import ContasReceber from '../../app/(app)/contas-a-receber'
import Pdv from '../../app/(app)/pdv'
import CriarConta from '../../app/criar-conta'
import ErroDaTela from '@/components/ErroDaTela'
import Tutorial from '@/components/Tutorial'
import { setCurrentScreen } from '@/lib/error-capture'
import { encerrarSessao } from '@/lib/session'
import { iniciarTutorial } from '@/lib/tutorial'
import { trackUsage, USAGE_FLUSH_DELAY_MS } from '@/lib/usage-events'
import { fakeApi, offline, refusal, reply } from '../support/fake-api'
import { nativeAlert } from '../support/native-alert'
import { HEADER_ROUTES, renderScreen, signIn } from '../support/render-screen'

/** Os eventos de uso do app, da tela ate a borda da rede — spec 014, NR-414. */

const EVENTS = 'POST /usage-events'
const ANONYMOUS = 'POST /usage-events/anonymous'

/** Deixa o lote vencer e sair. */
const wait = () => act(async () => void (await jest.advanceTimersByTimeAsync(USAGE_FLUSH_DELAY_MS)))

/** O que a api recebeu, conferido pelo mesmo schema que ela usa. */
async function received(): Promise<UsageEventInput[]> {
  await wait()
  return fakeApi
    .callsTo(EVENTS)
    .flatMap((call) => usageEventBatchInputSchema.parse(call.body).events)
    .map((event) => usageEventInputSchema.parse(event))
}

const names = async () => (await received()).map(({ name }) => name)

const RICE = {
  id: 'product-1',
  internalCode: '0001',
  description: 'Arroz 5kg',
  salePriceCents: 2890,
  costPriceCents: 2000,
  stock: 5,
  minStock: 0,
  category: null,
  isActive: true,
  photoId: null,
}

const SALE = {
  sale: {
    id: 'sale-1',
    number: 1,
    grossAmountCents: 2890,
    costAmountCents: 2000,
    taxAmountCents: 0,
    cardFeeAmountCents: 0,
    netAmountCents: 2890,
    changeCents: 0,
  },
  replayed: false,
}

async function openPdv() {
  await signIn()
  fakeApi.serve({
    'GET /taxas-de-recebimento': refusal('Sem tabela.', 404),
    'GET /produtos/catalogo': reply({ products: [RICE], total: 1 }),
    'POST /vendas/notas/reconciliar': reply({}),
    'GET /empresa/credenciais-fiscais': reply({
      hasCertificate: false,
      certificateExpiresAt: null,
    }),
  })
  return renderScreen('pdv', Pdv)
}

type PdvView = Awaited<ReturnType<typeof openPdv>>

async function addRice({ user, screen }: PdvView) {
  await user.press(screen.getByRole('button', { name: 'Buscar' }))
  await user.press(await screen.findByText('Arroz 5kg'))
}

async function closeSale({ user, screen }: PdvView) {
  await user.press(screen.getByRole('button', { name: 'Fechar venda' }))
  await user.press(screen.getByRole('button', { name: 'Fechar' }))
}

async function cancelSale({ user, screen }: PdvView) {
  await user.press(screen.getByRole('button', { name: 'Cancelar' }))
  await nativeAlert.tap('Cancelar venda')
}

const SALE_STEPS = ['sale_started', 'sale_item_added', 'sale_payment_chosen']

describe('os passos da venda no balcao', () => {
  it('saem com os nomes do site, a tela e a plataforma, e sem a venda concluida', async () => {
    fakeApi.on('POST /sales', reply(SALE, 201))
    const view = await openPdv()

    await addRice(view)
    await view.user.press(view.screen.getByRole('button', { name: 'Pix' }))
    await closeSale(view)

    expect(await received()).toEqual(
      SALE_STEPS.map((name) => ({
        name,
        platform: 'mobile',
        screen: '/pdv',
        ageMs: expect.any(Number),
      })),
    )
    /* Nada alem dos campos do contrato: nem produto, nem valor. */
    expect(JSON.stringify(fakeApi.callsTo(EVENTS).map(({ body }) => body))).not.toMatch(
      /Arroz|2890|product-1/,
    )
    expect(fakeApi.callsTo(EVENTS)[0]?.headers.authorization).toBe('Bearer token-de-teste')
  })

  it('fechar sem tocar em forma nenhuma conta o dinheiro como escolhido', async () => {
    fakeApi.on('POST /sales', reply(SALE, 201))
    const view = await openPdv()

    await addRice(view)
    await closeSale(view)

    expect(await names()).toEqual(SALE_STEPS)
  })

  it('cancelar a venda conta como abandono', async () => {
    const view = await openPdv()
    await addRice(view)

    await cancelSale(view)

    expect(await names()).toEqual(['sale_started', 'sale_item_added', 'sale_abandoned'])
  })

  it('perder a tela com o carrinho cheio conta como abandono', async () => {
    const view = await openPdv()
    await addRice(view)

    await act(async () => view.screen.unmount())

    expect(await names()).toEqual(['sale_started', 'sale_item_added', 'sale_abandoned'])
  })

  it('depois de uma recusa da api, cancelar conta como abandono', async () => {
    fakeApi.on('POST /sales', refusal('Caixa fechado.'))
    const view = await openPdv()
    await addRice(view)
    await closeSale(view)

    await cancelSale(view)

    expect(await names()).toContain('sale_abandoned')
  })

  it.each([
    ['sem resposta', offline],
    ['com a chave ja usada', refusal('Chave ja usada.', 409)],
    [
      'em conflito com uma venda gravada',
      reply(
        {
          error: {
            code: 'SALE_ALREADY_REGISTERED',
            message: 'Ja registrada.',
            details: {
              reason: 'sale_already_registered',
              sale: { id: '3f0c1c52-5d0f-4c1e-9a55-0d6f6f3a1b01', number: 7 },
              missingItems: [],
            },
          },
        },
        409,
      ),
    ],
  ])('tentativa %s nao vira abandono ao cancelar', async (_, answer) => {
    fakeApi.on('POST /sales', answer)
    const view = await openPdv()
    await addRice(view)
    await closeSale(view)

    await cancelSale(view)

    expect(await names()).toEqual(SALE_STEPS)
  })
})

describe('medir nao atrapalha a venda', () => {
  it('com a rota de eventos pendurada, a venda fecha e o resumo aparece', async () => {
    fakeApi.on(EVENTS, () => new Promise<never>(() => undefined))
    fakeApi.on('POST /sales', reply(SALE, 201))
    const view = await openPdv()
    await addRice(view)
    /* O lote sai antes do fechamento, e fica sem resposta. */
    await wait()
    expect(fakeApi.callsTo(EVENTS)).toHaveLength(1)

    await closeSale(view)

    expect(await view.screen.findByText('Venda 1')).toBeOnTheScreen()
    expect(fakeApi.callsTo('POST /sales')).toHaveLength(1)
  })

  it('com a venda pendurada, os eventos continuam saindo', async () => {
    fakeApi.on('POST /sales', () => new Promise<never>(() => undefined))
    const view = await openPdv()
    await addRice(view)

    await closeSale(view)

    expect(await names()).toEqual(SALE_STEPS)
  })

  it.each([
    ['recusa a sessao', refusal('Sessao vencida.', 401)],
    ['esta fora', refusal('Erro.', 500)],
  ])('quando a api de eventos %s, nada aparece para quem esta vendendo', async (_, answer) => {
    fakeApi.on(EVENTS, answer)
    const view = await openPdv()
    await addRice(view)

    await wait()

    expect(nativeAlert.last()).toBeUndefined()
    expect(view.screen.getByText('Arroz 5kg')).toBeOnTheScreen()
  })
})

describe('sem internet', () => {
  beforeEach(() => jest.useFakeTimers())

  it('o evento e descartado: sem fila no aparelho e sem nova tentativa', async () => {
    await signIn()
    const stored = await AsyncStorage.getAllKeys()
    fakeApi.on(EVENTS, offline)

    trackUsage('screen_viewed', '/inicio')
    await wait()
    expect(fakeApi.callsTo(EVENTS)).toHaveLength(1)
    expect(await AsyncStorage.getAllKeys()).toEqual(stored)

    /* A internet volta: nada do que se perdeu e mandado de novo. */
    fakeApi.on(EVENTS, reply({ accepted: 1, rejected: [] }, 202))
    await wait()
    expect(fakeApi.callsTo(EVENTS)).toHaveLength(1)
    trackUsage('screen_viewed', '/clientes')
    await wait()
    expect(fakeApi.callsTo(EVENTS)[1]?.body).toMatchObject({ events: [{ screen: '/clientes' }] })
    expect((fakeApi.callsTo(EVENTS)[1]?.body as { events: unknown[] }).events).toHaveLength(1)
  })

  it('o lote cheio sai no teto do contrato', async () => {
    await signIn()

    Array.from({ length: MAX_USAGE_EVENTS_PER_BATCH + 1 }).forEach(() =>
      trackUsage('screen_viewed', '/inicio'),
    )
    await wait()

    expect(
      fakeApi.callsTo(EVENTS).map(({ body }) => (body as { events: unknown[] }).events.length),
    ).toEqual([MAX_USAGE_EVENTS_PER_BATCH, 1])
  })
})

describe('quem nao esta na conta', () => {
  beforeEach(() => jest.useFakeTimers())

  it('nao gera evento', async () => {
    await encerrarSessao()

    trackUsage('screen_viewed', '/login')

    expect(await received()).toEqual([])
  })

  it('e o que sobrou na fila ao sair da conta nao e mandado', async () => {
    await signIn()
    trackUsage('screen_viewed', '/inicio')

    await encerrarSessao()

    expect(await received()).toEqual([])
  })

  it('tela fora da lista do app nao vira evento', async () => {
    await signIn()

    trackUsage('screen_viewed', '/clientes/123')

    expect(await received()).toEqual([])
  })

  it('so o cadastro iniciado sai, uma vez, sem identificar ninguem', async () => {
    await encerrarSessao()
    const { user, screen } = await renderScreen('criar-conta', CriarConta)
    await wait()
    expect(fakeApi.callsTo(ANONYMOUS)).toHaveLength(0)

    await user.type(screen.getByLabelText('Seu nome'), 'Dona')
    await wait()

    const calls = fakeApi.callsTo(ANONYMOUS)
    expect(calls).toHaveLength(1)
    expect(anonymousUsageEventInputSchema.parse(calls[0]?.body)).toMatchObject({
      name: 'signup_started',
      platform: 'mobile',
      screen: '/criar-conta',
    })
    expect(calls[0]?.headers.authorization).toBeUndefined()
  })
})

describe('as outras jornadas', () => {
  it('cada tela aberta conta, pela rota modelo, e o app indo para o fundo manda o lote', async () => {
    const listeners = jest.spyOn(AppState, 'addEventListener')
    await signIn()
    await renderScreen('perfil', () => null, { layout: LayoutRaiz })

    await act(async () =>
      listeners.mock.calls.forEach(([, listener]) =>
        (listener as (s: string) => void)('background'),
      ),
    )

    expect(fakeApi.callsTo(EVENTS)).toHaveLength(1)
    expect(await received()).toContainEqual(
      expect.objectContaining({ name: 'screen_viewed', screen: '/perfil', platform: 'mobile' }),
    )
    listeners.mockClear()
  })

  it('abrir o assistente conta a conversa com o Buddy', async () => {
    await signIn()
    fakeApi.serve(HEADER_ROUTES)

    await renderScreen('assistente', Assistente)

    expect(await names()).toEqual(['buddy_opened'])
  })

  it('abrir a cobranca de um cliente conta a cobranca iniciada, e nao a enviada', async () => {
    await signIn()
    fakeApi.serve({
      'GET /contas-a-receber': reply({
        grupos: [
          {
            faixa: 'vencidas',
            totalCents: 5_000,
            receivables: [
              {
                id: 'receivable-1',
                saleId: null,
                customerId: 'customer-1',
                customerName: 'Cliente Teste',
                description: 'Compra fiado',
                amountCents: 5_000,
                settledAmountCents: 0,
                dueDate: '2020-01-10',
                status: 'open',
                createdAt: '2020-01-01T12:00:00.000Z',
                lastChargedAt: null,
                lastChargeChannel: null,
              },
            ],
          },
        ],
        totalCents: 5_000,
        temVencidas: true,
      }),
      'GET /clientes/customer-1/cobranca': refusal('Sem telefone.'),
    })
    const { user, screen } = await renderScreen('contas-a-receber', ContasReceber, {
      layout: LayoutRaiz,
    })

    await user.press(await screen.findByRole('button', { name: 'Cobrar Cliente Teste' }))

    const events = await received()
    expect(events).toContainEqual(
      expect.objectContaining({ name: 'charge_started', screen: '/contas-a-receber' }),
    )
  })

  it.each([
    ['pular o tutorial conta', 'Pular', ['tutorial_skipped']],
    ['avancar nele nao conta', 'Próximo', []],
  ])('%s', async (_, button, expected) => {
    await signIn()
    const { user, screen } = await renderScreen(
      'inicio',
      function WithTutorial() {
        return <Tutorial />
      },
      { layout: LayoutRaiz },
    )
    await act(async () => iniciarTutorial())

    await user.press(screen.getByText(button))

    expect((await names()).filter((name) => name !== 'screen_viewed')).toEqual(expected)
  })

  it('a tela de erro e o chamado aberto por ela contam, sem a mensagem do erro', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined)
    await signIn()
    fakeApi.on('POST /suporte/chamados', reply({ protocol: 'SUP-1' }, 201))
    const error = new Error('cliente Maria nao encontrado')
    /* A rota modelo quem diz e o layout raiz, pelas pastas do expo-router. */
    setCurrentScreen(['(app)', 'relatorios'])
    const { user, screen } = await renderScreen('relatorios', function Broken() {
      return <ErroDaTela error={error} retry={async () => undefined} />
    })

    await user.press(screen.getByRole('button', { name: 'Avisar o suporte' }))

    const events = await received()
    expect(events.filter(({ name }) => name !== 'screen_viewed')).toEqual(
      ['error_screen_viewed', 'error_ticket_opened'].map((name) =>
        expect.objectContaining({ name, screen: '/relatorios' }),
      ),
    )
    expect(JSON.stringify(fakeApi.callsTo(EVENTS).map(({ body }) => body))).not.toContain('Maria')
  })
})
