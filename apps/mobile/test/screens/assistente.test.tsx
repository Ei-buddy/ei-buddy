import { fireEvent } from '@testing-library/react-native'
import { act } from 'expo-router/testing-library'
import Assistente from '../../app/(app)/assistente'
import { fakeApi, offline, refusal, reply, unreadable } from '../support/fake-api'
import { HEADER_ROUTES, renderScreen, signIn } from '../support/render-screen'

const PROPOSAL = {
  kind: 'confirmation',
  text: 'Vou lançar a conta de luz de R$ 100,00.',
  confirmationId: 'proposal-1',
}
const DONE = { kind: 'answer', text: 'Pronto, lancei a conta de luz.' }
const CANCELLED = { kind: 'answer', text: 'Certo, não gravei nada.' }

/* O que os botoes mandam e o contrato com o agente (NR-061). */
const YES = 'Sim, pode confirmar.'
const NO = 'Não, cancela.'

async function open(params = '') {
  await signIn()
  fakeApi.serve(HEADER_ROUTES)
  return renderScreen('assistente', Assistente, { destinations: ['cliente-form'], params })
}

type View = Awaited<ReturnType<typeof open>>

async function ask({ user, screen }: View, question: string) {
  await user.type(screen.getByLabelText('Mensagem'), question)
  await user.press(screen.getByRole('button', { name: 'Enviar' }))
}

const sent = () =>
  fakeApi.callsTo('POST /agent/messages').map((call) => (call.body as { text: string }).text)

const lastBody = () => fakeApi.callsTo('POST /agent/messages').at(-1)?.body

/** O agente propoe no pedido e responde ao aceite ou a recusa. */
function proposes() {
  fakeApi.on('POST /agent/messages', ({ body }) => {
    const { text } = body as { text: string }
    if (text === YES) return reply(DONE)
    if (text === NO) return reply(CANCELLED)
    return reply(PROPOSAL)
  })
}

describe('Assistente (Buddy)', () => {
  it('sem conversa, convida a perguntar e nao envia mensagem vazia', async () => {
    const { user, screen } = await open()

    expect(screen.getByText('Como posso ajudar?')).toBeOnTheScreen()
    expect(screen.getByRole('button', { name: 'Enviar' })).toBeDisabled()
    await user.press(screen.getByRole('button', { name: 'Enviar' }))
    expect(sent()).toEqual([])
  })

  it('mostra a pergunta e a resposta do Buddy', async () => {
    fakeApi.on('POST /agent/messages', reply({ kind: 'answer', text: 'Hoje: R$ 57,80.' }))
    const view = await open()

    await ask(view, 'Quanto vendi hoje?')

    expect(await view.screen.findByText('Hoje: R$ 57,80.')).toBeOnTheScreen()
    expect(view.screen.getByText('Quanto vendi hoje?')).toBeOnTheScreen()
    expect(view.screen.getByLabelText('Mensagem').props.value).toBe('')
  })

  it('com a pergunta vinda de outra tela, so envia quando a pessoa confirma', async () => {
    fakeApi.on('POST /agent/messages', reply({ kind: 'answer', text: 'Ranking pronto.' }))
    const view = await open('?pergunta=Ranking%20dos%20clientes')

    expect(view.screen.getByLabelText('Mensagem').props.value).toBe('Ranking dos clientes')
    expect(sent()).toEqual([])

    await view.user.press(view.screen.getByRole('button', { name: 'Enviar' }))
    expect(await view.screen.findByText('Ranking pronto.')).toBeOnTheScreen()
  })

  it('quando a api recusa, diz o motivo e mantem a pergunta na conversa', async () => {
    const message = 'Limite de mensagens atingido. Tente em um minuto.'
    fakeApi.on('POST /agent/messages', refusal(message, 429))
    const view = await open()

    await ask(view, 'Quanto vendi hoje?')

    expect(await view.screen.findByText(message)).toBeOnTheScreen()
    expect(view.screen.getByText('Quanto vendi hoje?')).toBeOnTheScreen()
  })

  it.each([
    ['sem conexao', offline],
    ['com a resposta cortada no caminho', unreadable(200)],
    ['com 502 de um proxy', unreadable(502)],
    ['com 503 de um proxy', unreadable(503)],
    ['com 504 de um proxy', unreadable(504)],
  ])('%s, diz como repetir o pedido e o toque sem gravar duas vezes', async (_, answer) => {
    fakeApi.on('POST /agent/messages', answer)
    const view = await open()
    await ask(view, 'Lance a conta de luz de 100')
    expect(await view.screen.findByText(/Mande a mesma mensagem de novo/)).toBeOnTheScreen()

    proposes()
    await ask(view, 'Lance a conta de luz de 100')
    const yes = await view.screen.findByRole('button', { name: 'Sim' })
    fakeApi.on('POST /agent/messages', answer)
    await view.user.press(yes)

    expect(await view.screen.findByText(/Toque de novo na proposta/)).toBeOnTheScreen()
    expect(view.screen.getByRole('button', { name: 'Sim' })).toBeOnTheScreen()
  })

  it('o Buddy nao responde nunca: a espera acaba e os botoes voltam', async () => {
    proposes()
    const view = await open()
    await ask(view, 'Lance a conta de luz de 100')
    const yes = await view.screen.findByRole('button', { name: 'Sim' })

    fakeApi.on('POST /agent/messages', () => new Promise(() => {}))
    fireEvent.press(yes)
    expect(await view.screen.findByText('digitando...')).toBeOnTheScreen()
    await act(async () => void jest.advanceTimersByTime(45_000))

    expect(await view.screen.findByText(/Toque de novo na proposta/)).toBeOnTheScreen()
    expect(view.screen.getByRole('button', { name: 'Sim' })).toBeOnTheScreen()
  })

  it('antes do aceite, a unica coisa enviada e o pedido', async () => {
    proposes()
    const view = await open()

    await ask(view, 'Lance a conta de luz de 100')

    expect(await view.screen.findByRole('button', { name: 'Sim' })).toBeOnTheScreen()
    expect(view.screen.getByRole('button', { name: 'Não' })).toBeOnTheScreen()
    await act(async () => void jest.advanceTimersByTime(60_000))
    expect(sent()).toEqual(['Lance a conta de luz de 100'])
  })

  it('o Sim envia o aceite e a proposta sai da tela', async () => {
    proposes()
    const view = await open()
    await ask(view, 'Lance a conta de luz de 100')

    await view.user.press(await view.screen.findByRole('button', { name: 'Sim' }))

    expect(await view.screen.findByText(DONE.text)).toBeOnTheScreen()
    expect(sent()).toEqual(['Lance a conta de luz de 100', YES])
    expect(view.screen.queryByRole('button', { name: 'Sim' })).toBeNull()
  })

  it('o Nao envia so a recusa, e nao sobra Sim para tocar depois', async () => {
    proposes()
    const view = await open()
    await ask(view, 'Lance a conta de luz de 100')

    await view.user.press(await view.screen.findByRole('button', { name: 'Não' }))

    expect(await view.screen.findByText(CANCELLED.text)).toBeOnTheScreen()
    expect(sent()).toEqual(['Lance a conta de luz de 100', NO])
    expect(view.screen.queryByRole('button', { name: 'Sim' })).toBeNull()
  })

  it('toque duplo no Sim, com a rede lenta, manda um aceite so', async () => {
    let release = () => {}
    const slow = new Promise<void>((resolve) => (release = resolve))
    fakeApi.on('POST /agent/messages', async ({ body }) => {
      if ((body as { text: string }).text !== YES) return reply(PROPOSAL)
      await slow
      return reply(DONE)
    })
    const view = await open()
    await ask(view, 'Lance a conta de luz de 100')
    const yes = await view.screen.findByRole('button', { name: 'Sim' })

    fireEvent.press(yes)
    fireEvent.press(yes)

    expect(view.screen.getByText('digitando...')).toBeOnTheScreen()
    await act(async () => release())
    expect(await view.screen.findByText(DONE.text)).toBeOnTheScreen()
    expect(sent().filter((text) => text === YES)).toHaveLength(1)
  })

  it('uma proposta nova tira os botoes da anterior', async () => {
    proposes()
    const view = await open()
    await ask(view, 'Lance a conta de luz de 100')
    await view.screen.findByRole('button', { name: 'Sim' })

    await ask(view, 'Na verdade são 120')

    expect(view.screen.getAllByRole('button', { name: 'Sim' })).toHaveLength(1)
  })

  it('o Sim diz ao servidor a qual proposta responde', async () => {
    proposes()
    const view = await open()
    await ask(view, 'Lance a conta de luz de 100')

    await view.user.press(await view.screen.findByRole('button', { name: 'Sim' }))

    expect(await view.screen.findByText(DONE.text)).toBeOnTheScreen()
    expect(fakeApi.callsTo('POST /agent/messages').at(-1)?.body).toEqual({
      text: YES,
      confirmationId: PROPOSAL.confirmationId,
    })
  })

  it('sem conexao no Sim, os botoes voltam e o segundo toque manda a mesma proposta', async () => {
    proposes()
    const view = await open()
    await ask(view, 'Lance a conta de luz de 100')
    const yes = await view.screen.findByRole('button', { name: 'Sim' })

    fakeApi.on('POST /agent/messages', offline)
    await view.user.press(yes)
    expect(await view.screen.findByText(/não grava duas vezes/)).toBeOnTheScreen()

    proposes()
    await view.user.press(view.screen.getByRole('button', { name: 'Sim' }))
    expect(await view.screen.findByText(DONE.text)).toBeOnTheScreen()
    expect(fakeApi.callsTo('POST /agent/messages').at(-1)?.body).toEqual({
      text: YES,
      confirmationId: PROPOSAL.confirmationId,
    })
  })

  it('a proposta se perdeu na volta: o texto digitado diz que a tela nao mostra nenhuma', async () => {
    fakeApi.on('POST /agent/messages', unreadable(200))
    const view = await open()
    await ask(view, 'Lance a conta de luz de 100')
    await view.screen.findByText(/Mande a mesma mensagem de novo/)

    proposes()
    await ask(view, 'pode')
    expect(await view.screen.findByRole('button', { name: 'Sim' })).toBeOnTheScreen()
    expect(lastBody()).toEqual({ text: 'pode', visibleConfirmationId: null })
  })

  it('app reaberto comeca sem conversa, e diz que nao mostra proposta', async () => {
    proposes()
    const before = await open()
    await ask(before, 'Lance a conta de luz de 100')
    await before.screen.findByRole('button', { name: 'Sim' })
    before.screen.unmount()

    const reopened = await open()
    await ask(reopened, 'pode')
    expect(lastBody()).toEqual({ text: 'pode', visibleConfirmationId: null })
  })

  it('com a proposta na tela, o texto digitado diz qual e; depois do toque, nenhuma', async () => {
    proposes()
    const view = await open()
    await ask(view, 'Lance a conta de luz de 100')
    await view.screen.findByRole('button', { name: 'Sim' })

    await ask(view, 'pode')
    expect(lastBody()).toEqual({ text: 'pode', visibleConfirmationId: PROPOSAL.confirmationId })

    await view.user.press(await view.screen.findByRole('button', { name: 'Sim' }))
    await view.screen.findByText(DONE.text)
    await ask(view, 'obrigada')
    expect(lastBody()).toEqual({ text: 'obrigada', visibleConfirmationId: null })
  })

  it('sem modelo na instalacao, o cadastro abre no formulario e nada e gravado pela conversa', async () => {
    fakeApi.on(
      'POST /agent/messages',
      refusal('Assistente indisponível.', 503, 'AGENT_NOT_CONFIGURED'),
    )
    const view = await open()

    await ask(view, 'Cadastrar cliente')

    expect(await view.screen.findByText('Abrir o cadastro de cliente?')).toBeOnTheScreen()
    expect(view.screen.queryByRole('button', { name: 'Sim' })).toBeNull()
    await view.user.press(view.screen.getByRole('button', { name: 'Abrir' }))
    expect(view.screen.getByText('Destino: cliente-form')).toBeOnTheScreen()
  })
})
