import { Linking } from 'react-native'
import Inicio from '../../app/(app)/inicio'
import { encerrarTutorial } from '@/lib/tutorial'
import { fakeApi, offline, reply } from '../support/fake-api'
import { HEADER_ROUTES, renderScreen, signIn } from '../support/render-screen'

/** O aviso de que a politica vai mudar, na tela principal — NR-415. */

const SEEN = 'POST /legal/aviso-de-mudanca/visto'
const CHANGE = { version: '2099-01-15', summary: 'O prazo dos registros de uso muda.' }
const TITLE = 'A Política de Privacidade muda em 15/01/2099'

/** A api: guarda quem ja viu, como a de verdade. */
function announce(change: typeof CHANGE | null) {
  let pending = change
  fakeApi.on('GET /legal/aviso-de-mudanca', () => reply({ change: pending }))
  fakeApi.on(SEEN, () => {
    pending = null
    return reply({ change: null })
  })
}

async function open() {
  await signIn()
  /* Sem o tutorial da primeira abertura por cima. */
  encerrarTutorial()
  fakeApi.serve({
    ...HEADER_ROUTES,
    'GET /auth/perfil': reply({ userName: 'Dona Teste', companyName: 'Mercearia Teste' }),
    'GET /relatorios/faturamento': offline,
    'GET /estoque/reposicao': reply({ items: [] }),
    'GET /sales': reply({
      sales: [],
      summary: { grossCents: 0, netCents: 0, salesCount: 0, averageTicketCents: null },
    }),
    'GET /contas-a-receber': offline,
    'GET /produtos': offline,
    'GET /assinatura': offline,
    'GET /legal/pendencias': reply({ pendentes: [] }),
  })
  return renderScreen('inicio', Inicio, { destinations: ['pdv'] })
}

const acknowledge = async ({ user, screen }: Awaited<ReturnType<typeof open>>) =>
  user.press(await screen.findByRole('button', { name: 'Entendi' }))

describe('aviso de mudanca da politica', () => {
  it('diz a data e o que muda, e o link leva a politica do site', async () => {
    announce(CHANGE)
    const openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(true)
    const { user, screen } = await open()

    expect(await screen.findByRole('header', { name: TITLE })).toBeOnTheScreen()
    expect(screen.getByText(CHANGE.summary)).toBeOnTheScreen()

    await user.press(screen.getByRole('link', { name: 'Ver o que muda' }))
    expect(openURL).toHaveBeenCalledWith(
      expect.stringMatching(/\/politica-de-privacidade#mudanca-anunciada$/),
    )
    /* Aparecer e abrir o link nao contam como visto. */
    expect(fakeApi.callsTo(SEEN)).toEqual([])
    expect(screen.getByText(TITLE)).toBeOnTheScreen()
  })

  it('"Entendi" registra a versao que estava na tela, e o aviso nao volta', async () => {
    announce(CHANGE)
    const first = await open()
    await acknowledge(first)

    expect(first.screen.queryByText(TITLE)).toBeNull()
    expect(fakeApi.callsTo(SEEN).map((c) => c.body)).toEqual([{ version: CHANGE.version }])

    first.screen.unmount()
    const again = await open()
    expect(await again.screen.findByText('Abrir o balcão')).toBeOnTheScreen()
    expect(again.screen.queryByText(TITLE)).toBeNull()
  })

  it('sem sinal ao registrar, a pessoa segue trabalhando e o aviso volta depois', async () => {
    announce(CHANGE)
    fakeApi.on(SEEN, offline)
    const first = await open()
    await acknowledge(first)

    expect(first.screen.queryByText(TITLE)).toBeNull()
    await first.user.press(first.screen.getByText('Abrir o balcão'))
    expect(await first.screen.findByText('Destino: pdv')).toBeOnTheScreen()

    first.screen.unmount()
    const again = await open()
    expect(await again.screen.findByText(TITLE)).toBeOnTheScreen()
  })

  it.each([
    ['sem mudanca anunciada', reply({ change: null })],
    ['com a consulta fora do ar', offline],
  ])('%s, a tela abre normalmente', async (_, answer) => {
    fakeApi.on('GET /legal/aviso-de-mudanca', answer)
    const { screen } = await open()

    expect(await screen.findByText('Abrir o balcão')).toBeOnTheScreen()
    expect(screen.queryByText(/Política de Privacidade/)).toBeNull()
  })
})
