import { Linking } from 'react-native'
import ContasReceber from '../../app/(app)/contas-a-receber'
import { fakeApi, offline, refusal, reply } from '../support/fake-api'
import { renderScreen, signIn } from '../support/render-screen'

const receivable = (changes: Record<string, unknown> = {}) => ({
  id: 'receivable-1',
  saleId: null,
  customerId: 'customer-1',
  customerName: 'Cliente Teste',
  description: 'Compra fiado',
  amountCents: 5_000,
  settledAmountCents: 0,
  /* Longe no passado: vencido hoje e em qualquer dia em que o teste rodar. */
  dueDate: '2020-01-10',
  status: 'open',
  createdAt: '2020-01-01T12:00:00.000Z',
  lastChargedAt: null,
  lastChargeChannel: null,
  ...changes,
})

const list = (receivables: unknown[]) =>
  reply({
    grupos: [{ faixa: 'vencidas', totalCents: 5_000, receivables }],
    totalCents: 5_000,
    temVencidas: true,
  })

const DRAFT = {
  customerId: 'customer-1',
  customerName: 'Cliente Teste',
  phone: '11900000000',
  text: 'Olá, Cliente Teste. Há R$ 50,00 em aberto na Mercearia Teste.',
  receivableIds: ['receivable-1'],
  totalCents: 5_000,
  lastChargedAt: null,
  lastChargeChannel: null,
}

const CHARGE = 'GET /clientes/customer-1/cobranca'
const REGISTER = 'POST /clientes/customer-1/cobrancas'
const OFFLINE_MESSAGE = 'Sem conexão com o servidor. Verifique a internet e tente de novo.'

/* O WhatsApp e outro aplicativo: so da para ver o endereco que o app pediu. */
let openUrl: jest.SpyInstance
beforeEach(() => {
  openUrl = jest.spyOn(Linking, 'openURL').mockResolvedValue(true)
  openUrl.mockClear()
})

async function open(accounts = list([receivable()])) {
  await signIn()
  fakeApi.serve({ 'GET /contas-a-receber': accounts, [CHARGE]: reply(DRAFT) })
  return renderScreen('contas-a-receber', ContasReceber, { destinations: ['cliente'] })
}

type View = Awaited<ReturnType<typeof open>>

async function openCharge({ user, screen }: View) {
  await user.press(await screen.findByRole('button', { name: 'Cobrar Cliente Teste' }))
}

describe('Cobrar cliente (contas a receber)', () => {
  it('mostra o vencido com o total em aberto', async () => {
    const { screen } = await open()

    expect(await screen.findByText('Cliente Teste')).toBeOnTheScreen()
    expect(screen.getByText(/R\$\s50,00 em aberto/)).toBeOnTheScreen()
    expect(screen.getByRole('button', { name: 'Cobrar Cliente Teste' })).toBeOnTheScreen()
  })

  it('sem titulo nenhum, diz como lancar o primeiro', async () => {
    const { screen } = await open(reply({ grupos: [], totalCents: 0, temVencidas: false }))

    expect(await screen.findByText('Nenhuma conta a receber')).toBeOnTheScreen()
    expect(screen.getByText('Toque em Lançar para registrar o primeiro.')).toBeOnTheScreen()
  })

  it('quando a lista nao carrega, mostra o motivo e como tentar de novo', async () => {
    const { screen } = await open(offline)

    expect(await screen.findByText('Não foi possível carregar')).toBeOnTheScreen()
    expect(
      screen.getByText(`${OFFLINE_MESSAGE} Puxe para baixo para tentar de novo.`),
    ).toBeOnTheScreen()
  })

  it('mostra a mensagem, abre o WhatsApp e so entao registra a cobranca', async () => {
    fakeApi.on(REGISTER, () => {
      expect(openUrl).toHaveBeenCalled()
      return reply({
        lastChargedAt: new Date().toISOString(),
        lastChargeChannel: 'whatsapp_loja',
      })
    })
    const view = await open()
    await openCharge(view)
    expect(await view.screen.findByText(DRAFT.text)).toBeOnTheScreen()
    expect(openUrl).not.toHaveBeenCalled()
    fakeApi.on(
      'GET /contas-a-receber',
      list([
        receivable({
          lastChargedAt: new Date().toISOString(),
          lastChargeChannel: 'whatsapp_loja',
        }),
      ]),
    )

    await view.user.press(view.screen.getByRole('button', { name: 'Abrir WhatsApp' }))

    expect(await view.screen.findByText('Cobrança de Cliente Teste registrada.')).toBeOnTheScreen()
    expect(await view.screen.findByText(/^Cobrado hoje às /)).toBeOnTheScreen()
    expect(openUrl).toHaveBeenCalledWith(
      `https://wa.me/5511900000000?text=${encodeURIComponent(DRAFT.text)}`,
    )
    expect(fakeApi.callsTo(REGISTER)[0]?.body).toMatchObject({
      receivableIds: ['receivable-1'],
    })
  })

  it('quando a api recusa a cobranca, mostra o motivo e leva ate a ficha', async () => {
    const view = await open()
    fakeApi.on(CHARGE, refusal('Este cliente não tem telefone. Cadastre na ficha.'))

    await openCharge(view)

    expect(
      await view.screen.findByText('Este cliente não tem telefone. Cadastre na ficha.'),
    ).toBeOnTheScreen()
    expect(view.screen.queryByRole('button', { name: 'Abrir WhatsApp' })).toBeNull()
    await view.user.press(view.screen.getByRole('button', { name: 'Ver cliente' }))
    expect(view.screen.getByText('Destino: cliente')).toBeOnTheScreen()
  })

  it('o cliente pede para nao receber com a janela aberta: recusa sem abrir a conversa', async () => {
    const view = await open()
    await openCharge(view)
    const button = await view.screen.findByRole('button', { name: 'Abrir WhatsApp' })
    const reason = 'Este cliente pediu para não receber mensagens. Nada foi enviado.'
    fakeApi.on(CHARGE, refusal(reason, 403))

    await view.user.press(button)

    expect(await view.screen.findByText(reason)).toBeOnTheScreen()
    expect(view.screen.queryByRole('button', { name: 'Abrir WhatsApp' })).toBeNull()
    expect(openUrl).not.toHaveBeenCalled()
    expect(fakeApi.callsTo(REGISTER)).toHaveLength(0)
  })

  it('parte da divida foi paga com a janela aberta: mostra a mensagem nova antes de abrir', async () => {
    const view = await open()
    await openCharge(view)
    const button = await view.screen.findByRole('button', { name: 'Abrir WhatsApp' })
    const text = 'Olá, Cliente Teste. Há R$ 20,00 em aberto na Mercearia Teste.'
    fakeApi.on(CHARGE, reply({ ...DRAFT, text, totalCents: 2_000 }))

    await view.user.press(button)

    expect(await view.screen.findByText(text)).toBeOnTheScreen()
    expect(view.screen.getByText(/A cobrança mudou/)).toBeOnTheScreen()
    expect(openUrl).not.toHaveBeenCalled()

    fakeApi.on(REGISTER, reply({ lastChargedAt: null, lastChargeChannel: null }))
    await view.user.press(view.screen.getByRole('button', { name: 'Abrir WhatsApp' }))
    expect(await view.screen.findByText('Cobrança de Cliente Teste registrada.')).toBeOnTheScreen()
    expect(openUrl).toHaveBeenCalledWith(expect.stringContaining(encodeURIComponent(text)))
  })

  it('sem WhatsApp no aparelho, avisa e nao registra cobranca', async () => {
    openUrl.mockRejectedValue(new Error('no handler'))
    const view = await open()
    await openCharge(view)

    await view.user.press(await view.screen.findByRole('button', { name: 'Abrir WhatsApp' }))

    expect(
      await view.screen.findByText('Não deu para abrir o WhatsApp neste aparelho.'),
    ).toBeOnTheScreen()
    expect(fakeApi.callsTo(REGISTER)).toHaveLength(0)
  })

  it('se o registro falha, diz que a conversa abriu e a cobranca nao ficou', async () => {
    fakeApi.on(REGISTER, offline)
    const view = await open()
    await openCharge(view)

    await view.user.press(await view.screen.findByRole('button', { name: 'Abrir WhatsApp' }))

    expect(
      await view.screen.findByText(
        `A conversa abriu, mas a cobrança não ficou registrada: ${OFFLINE_MESSAGE}`,
      ),
    ).toBeOnTheScreen()
  })

  it('baixa recusada mostra o motivo e mantem o valor digitado', async () => {
    fakeApi.serve({
      'GET /contas-bancarias': reply({ accounts: [] }),
      'POST /contas-a-receber/receivable-1/baixas': refusal('Este título já foi baixado.', 409),
    })
    const view = await open()
    await view.user.press(await view.screen.findByRole('button', { name: 'Baixar' }))
    await view.user.press(view.screen.getByRole('radio', { name: 'Baixa parcial' }))
    await view.user.type(view.screen.getByLabelText('Valor recebido agora'), '10,00')

    await view.user.press(view.screen.getByRole('button', { name: /^Confirmar/ }))

    expect(await view.screen.findByText('Este título já foi baixado.')).toBeOnTheScreen()
    expect(view.screen.getByLabelText('Valor recebido agora').props.value).toBe('10,00')
  })
})
