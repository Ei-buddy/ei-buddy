import { Linking } from 'react-native'
import Inicio from '../../app/(app)/inicio'
import PrivacidadeETermos from '../../app/(app)/privacidade-e-termos'
import { encerrarTutorial } from '@/lib/tutorial'
import { fakeApi, offline, reply } from '../support/fake-api'
import { HEADER_ROUTES, renderScreen, signIn } from '../support/render-screen'

/** O app pede o aceite do documento novo logo na entrada, como o site — TRI-070. */

const ACCEPT = 'POST /legal/aceites'
const NEW_POLICY = { type: 'privacy', version: '2099-01-15', versaoAceitaAntes: '2026-01-01' }
const TITLE = 'Atualizamos nossos documentos'

/** A api: guarda o que falta aceitar, como a de verdade. */
function pendingAcceptance(pending: (typeof NEW_POLICY)[]) {
  let left = pending
  fakeApi.on('GET /legal/pendencias', () => reply({ pendentes: left }))
  fakeApi.on(ACCEPT, () => {
    left = []
    return reply({ pendentes: left })
  })
}

async function openHome() {
  await signIn()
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
    'GET /legal/aviso-de-mudanca': reply({ change: null }),
  })
  return renderScreen('inicio', Inicio, { destinations: ['pdv'] })
}

describe('aceite dos documentos legais', () => {
  it('aparece na entrada, abre o documento do site e some depois do aceite', async () => {
    pendingAcceptance([NEW_POLICY])
    const openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(true)
    const { user, screen } = await openHome()

    expect(await screen.findByRole('header', { name: TITLE })).toBeOnTheScreen()
    await user.press(screen.getByRole('link', { name: 'Política de Privacidade' }))
    expect(openURL).toHaveBeenCalledWith(expect.stringMatching(/\/politica-de-privacidade$/))
    /* Ler nao e aceitar. */
    expect(fakeApi.callsTo(ACCEPT)).toEqual([])

    await user.press(screen.getByRole('button', { name: 'Li e aceito' }))
    expect(fakeApi.callsTo(ACCEPT)).toHaveLength(1)
    expect(screen.queryByText(TITLE)).toBeNull()
  })

  it('o aceite que falhou diz por que, e o aviso continua', async () => {
    pendingAcceptance([NEW_POLICY])
    fakeApi.on(ACCEPT, offline)
    const { user, screen } = await openHome()

    await user.press(await screen.findByRole('button', { name: 'Li e aceito' }))
    expect(await screen.findByRole('alert')).toBeOnTheScreen()
    expect(screen.getByText(TITLE)).toBeOnTheScreen()
  })

  it.each([
    ['com tudo em dia', reply({ pendentes: [] })],
    ['com a consulta fora do ar', offline],
  ])('%s, a tela principal abre sem o aviso', async (_, answer) => {
    fakeApi.on('GET /legal/pendencias', answer)
    const { screen } = await openHome()

    expect(await screen.findByText('Abrir o balcão')).toBeOnTheScreen()
    expect(screen.queryByRole('button', { name: 'Li e aceito' })).toBeNull()
  })

  it('em "Privacidade e Termos", a lista acompanha o aceite', async () => {
    pendingAcceptance([NEW_POLICY])
    await signIn()
    fakeApi.serve({
      ...HEADER_ROUTES,
      'GET /legal/versoes': reply({ versoes: { privacy: '2099-01-15', terms: '2026-01-01' } }),
      'GET /suporte/chamados': offline,
    })
    const { user, screen } = await renderScreen('privacidade-e-termos', PrivacidadeETermos)

    expect(await screen.findByText('Versão 2099-01-15 · Aceite pendente')).toBeOnTheScreen()
    await user.press(screen.getByRole('button', { name: 'Li e aceito' }))
    expect(await screen.findByText('Versão 2099-01-15 · Aceito')).toBeOnTheScreen()
  })
})
