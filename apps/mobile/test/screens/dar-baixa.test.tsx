import ContasPagar from '../../app/(app)/contas-a-pagar'
import ContasReceber from '../../app/(app)/contas-a-receber'
import { fakeApi, offline, refusal, reply, unreadable } from '../support/fake-api'
import { renderScreen, signIn } from '../support/render-screen'

/** Dar baixa quando a resposta se perde — TRI-035. */

const MAY_BE_RECORDED =
  'Sem resposta. A baixa pode já ter sido registrada. Toque em "Confirmar" de novo: ela não entra duas vezes.'

const title = (changes: Record<string, unknown> = {}) => ({
  id: 'title-1',
  saleId: null,
  customerId: 'customer-1',
  customerName: 'Cliente Teste',
  supplier: 'Fornecedor Teste',
  description: 'Compra fiado',
  amountCents: 5_000,
  settledAmountCents: 0,
  dueDate: '2020-01-10',
  status: 'open',
  createdAt: '2020-01-01T12:00:00.000Z',
  lastChargedAt: null,
  lastChargeChannel: null,
  accountId: null,
  recurrenceId: null,
  ...changes,
})

const list = (changes?: Record<string, unknown>) =>
  reply({
    grupos: [
      {
        faixa: 'vencidas',
        totalCents: 5_000,
        receivables: [title(changes)],
        payables: [title(changes)],
      },
    ],
    totalCents: 5_000,
    temVencidas: true,
  })

const settled = (amountCents: number) => reply({ id: 'settlement-1', amountCents }, 201)

const RECEIVE = 'POST /contas-a-receber/title-1/baixas'
const PAY = 'POST /contas-a-pagar/title-1/baixas'

async function open(kind: 'receber' | 'pagar' = 'receber') {
  await signIn()
  fakeApi.serve({
    'GET /contas-a-receber': list(),
    'GET /contas-a-pagar': list(),
    'GET /contas-bancarias': reply({ accounts: [] }),
  })
  const view = await renderScreen(
    `contas-a-${kind}`,
    kind === 'pagar' ? ContasPagar : ContasReceber,
    {},
  )
  await startSettle(view)
  return view
}

type View = Awaited<ReturnType<typeof renderScreen>>

const startSettle = async ({ user, screen }: View) =>
  user.press(await screen.findByRole('button', { name: /^Baixar/ }))

async function typePartial({ user, screen }: View, value: string) {
  await user.press(screen.getByRole('radio', { name: 'Baixa parcial' }))
  const field = screen.getByLabelText('Valor recebido agora')
  await user.clear(field)
  await user.type(field, value)
}

const confirm = async ({ user, screen }: View) =>
  user.press(await screen.findByRole('button', { name: /^Confirmar R\$/ }))

const keysOf = (route: string) =>
  fakeApi.callsTo(route).map((call) => call.headers['idempotency-key'])

describe('Dar baixa', () => {
  it.each([
    ['sem conexao', offline],
    ['com a resposta cortada', unreadable(201)],
  ])('%s, diz que pode ter entrado e repete a mesma tentativa', async (_, lost) => {
    const view = await open()
    await typePartial(view, '20,00')
    fakeApi.on(RECEIVE, lost)

    await confirm(view)

    expect(await view.screen.findByText(MAY_BE_RECORDED)).toBeOnTheScreen()
    expect(view.screen.getByLabelText('Valor recebido agora').props.value).toBe('20,00')

    fakeApi.on(RECEIVE, settled(2_000))
    await confirm(view)

    expect(
      await view.screen.findByText(/^Baixa parcial de R\$\s20,00 registrada/),
    ).toBeOnTheScreen()
    const [first, second] = keysOf(RECEIVE)
    expect(first).toBeTruthy()
    expect(second).toBe(first)
  })

  it('na conta a pagar tambem', async () => {
    const view = await open('pagar')
    await view.user.press(await view.screen.findByRole('button', { name: 'Dinheiro do caixa' }))
    fakeApi.on(PAY, offline)

    await confirm(view)
    expect(await view.screen.findByText(MAY_BE_RECORDED)).toBeOnTheScreen()
    fakeApi.on(PAY, settled(5_000))
    await confirm(view)

    expect(await view.screen.findByText(/^Título quitado/)).toBeOnTheScreen()
    const [first, second] = keysOf(PAY)
    expect(first).toBeTruthy()
    expect(second).toBe(first)
  })

  it('mudou o valor com a duvida no ar: mostra o que entrou, atualiza o saldo e so entao e outra baixa', async () => {
    const view = await open()
    await typePartial(view, '20,00')
    fakeApi.on(RECEIVE, offline)
    await confirm(view)
    await view.screen.findByText(MAY_BE_RECORDED)

    const already = 'Uma baixa de R$ 20,00, com data de 23/12/2026, já tinha sido registrada.'
    fakeApi.on(RECEIVE, refusal(already, 409))
    fakeApi.on('GET /contas-a-receber', list({ settledAmountCents: 2_000 }))
    await typePartial(view, '30,00')
    await confirm(view)

    expect(await view.screen.findByText(already)).toBeOnTheScreen()
    expect(await view.screen.findByText('Este valor quita o título')).toBeOnTheScreen()

    fakeApi.on(RECEIVE, settled(3_000))
    await confirm(view)
    expect(await view.screen.findByText(/^Título quitado/)).toBeOnTheScreen()

    const [first, second, third] = keysOf(RECEIVE)
    expect(second).toBe(first)
    expect(third).not.toBe(first)
  })

  it('fechou sem saber: avisa, le o saldo de novo, e a proxima e outra baixa', async () => {
    const view = await open()
    await typePartial(view, '20,00')
    fakeApi.on(RECEIVE, offline)
    await confirm(view)
    await view.screen.findByText(MAY_BE_RECORDED)
    fakeApi.on('GET /contas-a-receber', list({ settledAmountCents: 2_000 }))

    /* O fundo escuro tambem se chama Cancelar; o botao vem depois dele. */
    await view.user.press(view.screen.getAllByRole('button', { name: 'Cancelar' }).at(-1)!)

    expect(
      await view.screen.findByText('Confira na lista se a baixa foi registrada.'),
    ).toBeOnTheScreen()
    await startSettle(view)
    fakeApi.on(RECEIVE, settled(3_000))
    await view.user.press(await view.screen.findByRole('button', { name: /^Confirmar R\$\s30,00/ }))

    expect(await view.screen.findByText(/^Título quitado/)).toBeOnTheScreen()
    const [first, second] = keysOf(RECEIVE)
    expect(second).not.toBe(first)
  })
})
