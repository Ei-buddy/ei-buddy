import Vendas from '../../app/(app)/vendas'
import { fakeApi, offline, refusal, reply } from '../support/fake-api'
import { renderScreen, signIn } from '../support/render-screen'

const sale = (changes: Record<string, unknown> = {}) => ({
  id: 'sale-1',
  number: 1,
  soldAt: new Date().toISOString(),
  customerName: 'Cliente Teste',
  items: [
    {
      productId: 'product-1',
      description: 'Arroz 5kg',
      quantity: 1,
      unitPriceCents: 2_890,
      returnedQuantity: 0,
    },
  ],
  grossAmountCents: 2_890,
  discountCents: 0,
  payments: [{ method: 'cash', amountCents: 2_890 }],
  netAmountCents: 2_890,
  taxAmountCents: 0,
  invoiceNumber: null,
  status: 'completed',
  refundedAmountCents: 0,
  ...changes,
})

const history = (sales: unknown[]) =>
  reply({
    sales,
    total: sales.length,
    summary: {
      salesCount: sales.length,
      grossCents: 2_890 * sales.length,
      netAfterFeesCents: 2_890 * sales.length,
      averageTicketCents: sales.length === 0 ? null : 2_890,
    },
  })

const VALID_CERTIFICATE = reply({ hasCertificate: true, certificateExpiresAt: '2099-12-31' })
const NO_CERTIFICATE = reply({ hasCertificate: false, certificateExpiresAt: null })

const rejected = (message: string) =>
  reply({ status: 'rejected', rejection: { code: '778', message } })
const AUTHORIZED = reply({
  status: 'authorized',
  number: 7,
  accessKey: '0'.repeat(44),
  danfeUrl: 'https://example.com/danfe.pdf',
})

const NOTE = 'GET /vendas/sale-1/nota'
const REQUEST_NOTE = 'POST /vendas/sale-1/nota'
const SERVICE_NOTE = 'GET /vendas/sale-1/nfse'
const BAD_NCM = 'NCM inválido no produto Arroz 5kg. Corrija o NCM no cadastro do produto.'

async function open({ sales = [sale()] as unknown[], certificate = VALID_CERTIFICATE } = {}) {
  await signIn()
  fakeApi.serve({
    'GET /sales': history(sales),
    'GET /empresa/credenciais-fiscais': certificate,
    [NOTE]: reply({ status: 'pending' }),
    [SERVICE_NOTE]: reply({ serviceInvoice: null }),
  })
  return renderScreen('vendas', Vendas, { destinations: ['pdv'] })
}

type View = Awaited<ReturnType<typeof open>>

async function openSale({ user, screen }: View) {
  await user.press(await screen.findByRole('button', { name: '#1 · Cliente Teste' }))
  await screen.findByText('NFS-e — serviços')
}

const processing = (isWithdrawn: boolean) =>
  reply({ status: 'processing', requestedAt: '2026-12-22T12:00:00.000Z', isWithdrawn })

describe('Emitir nota (vendas)', () => {
  it('emite a NFC-e da venda e a lista passa a mostrar o numero', async () => {
    const view = await open()
    await openSale(view)
    expect(await view.screen.findByText('Nenhuma NFC-e emitida para esta venda.')).toBeOnTheScreen()
    fakeApi.serve({
      [REQUEST_NOTE]: reply({ status: 'pending' }),
      [NOTE]: AUTHORIZED,
      'GET /sales': history([sale({ invoiceNumber: 7 })]),
    })

    await view.user.press(view.screen.getByRole('button', { name: 'Emitir NFC-e' }))

    expect(await view.screen.findByText('NFC-e 7')).toBeOnTheScreen()
    expect(view.screen.queryByRole('button', { name: 'Emitir NFC-e' })).toBeNull()
    expect(fakeApi.callsTo(REQUEST_NOTE)).toHaveLength(1)
  })

  it('sem venda nenhuma, convida a fazer a primeira', async () => {
    const view = await open({ sales: [] })
    await view.user.press(view.screen.getByRole('button', { name: 'Tudo' }))

    expect(await view.screen.findByText('Nenhuma venda ainda')).toBeOnTheScreen()
    await view.user.press(view.screen.getByRole('button', { name: 'Fazer a primeira venda' }))
    expect(view.screen.getByText('Destino: pdv')).toBeOnTheScreen()
  })

  it('quando o historico nao carrega, mostra o motivo e tenta de novo', async () => {
    const view = await open()
    fakeApi.on('GET /sales', offline)

    expect(await view.screen.findByText(/Sem conexão com o servidor/)).toBeOnTheScreen()
    fakeApi.on('GET /sales', history([sale()]))
    await view.user.press(view.screen.getByRole('button', { name: 'Tentar de novo' }))

    expect(await view.screen.findByRole('button', { name: '#1 · Cliente Teste' })).toBeOnTheScreen()
  })

  it('nota recusada mostra o motivo, e tentar de novo depois de corrigir emite', async () => {
    const view = await open()
    fakeApi.on(NOTE, rejected(BAD_NCM))
    await openSale(view)

    expect(await view.screen.findByText('NFC-e recusada')).toBeOnTheScreen()
    expect(view.screen.getByText(BAD_NCM)).toBeOnTheScreen()
    fakeApi.serve({
      [REQUEST_NOTE]: reply({ status: 'pending' }),
      [NOTE]: AUTHORIZED,
      'GET /sales': history([sale({ invoiceNumber: 7 })]),
    })
    await view.user.press(view.screen.getByRole('button', { name: 'Tentar de novo' }))

    expect(await view.screen.findByText('NFC-e 7')).toBeOnTheScreen()
  })

  it.each([
    ['a SEFAZ recusa', { [REQUEST_NOTE]: reply({ status: 'pending' }), [NOTE]: rejected(BAD_NCM) }],
    ['a api recusa o pedido', { [REQUEST_NOTE]: refusal(BAD_NCM) }],
  ])('quando %s na hora de emitir, mostra o motivo e deixa repetir', async (_, routes) => {
    const view = await open()
    await openSale(view)
    const emit = await view.screen.findByRole('button', { name: 'Emitir NFC-e' })
    fakeApi.serve(routes)

    await view.user.press(emit)

    expect(await view.screen.findByText(BAD_NCM)).toBeOnTheScreen()
    expect(view.screen.getByRole('button', { name: 'Tentar de novo' })).toBeOnTheScreen()
  })

  it('nota pedida e sem resposta diz que esta a caminho, e deixa tentar agora', async () => {
    const view = await open()
    fakeApi.on(NOTE, processing(false))
    await openSale(view)

    expect(await view.screen.findByText('NFC-e em processamento')).toBeOnTheScreen()
    expect(view.screen.getByText(/Ela sai sozinha/)).toBeOnTheScreen()
    expect(view.screen.queryByText(/Nenhuma NFC-e/)).toBeNull()
    expect(view.screen.getByRole('button', { name: 'Tentar agora' })).toBeOnTheScreen()
  })

  it('venda estornada com nota sem resposta mostra a espera, sem botao de emitir', async () => {
    const view = await open({ sales: [sale({ status: 'cancelled' })] })
    fakeApi.on(NOTE, processing(true))
    await openSale(view)

    expect(await view.screen.findByText('NFC-e em processamento')).toBeOnTheScreen()
    expect(view.screen.getByText(/A venda foi estornada/)).toBeOnTheScreen()
    expect(view.screen.queryByRole('button', { name: 'Continuar a emissão' })).toBeNull()
  })

  it('sem certificado, diz onde cadastrar em vez de oferecer a emissao', async () => {
    const view = await open({ certificate: NO_CERTIFICATE })
    await openSale(view)

    expect(
      await view.screen.findByText(
        'Para emitir, cadastre um certificado digital A1 válido pelo computador, em Empresa.',
      ),
    ).toBeOnTheScreen()
    expect(view.screen.queryByRole('button', { name: 'Emitir NFC-e' })).toBeNull()
  })

  it('NFS-e recusada mostra o motivo e oferece tentar de novo', async () => {
    const view = await open()
    const reason = 'Código de serviço inválido. Corrija o NBS no cadastro do produto.'
    fakeApi.on(
      SERVICE_NOTE,
      reply({
        serviceInvoice: {
          status: 'rejected',
          amountCents: 2_890,
          number: null,
          accessKey: null,
          danfseUrl: null,
          publicUrl: null,
          rejection: { code: 'E001', message: reason },
        },
      }),
    )

    await openSale(view)

    expect(await view.screen.findByText(reason)).toBeOnTheScreen()
    expect(view.screen.getByRole('button', { name: 'Tentar de novo' })).toBeOnTheScreen()
  })

  it('cancelamento recusado mostra o motivo e mantem a justificativa', async () => {
    const view = await open({ sales: [sale({ invoiceNumber: 7 })] })
    fakeApi.on(
      'POST /vendas/sale-1/nota/cancelamento',
      refusal('O prazo de 30 minutos para cancelar esta nota já passou.'),
    )
    await openSale(view)
    await view.user.press(view.screen.getByRole('button', { name: 'Cancelar nota' }))
    await view.user.type(view.screen.getByLabelText('Justificativa'), 'Valor digitado errado')

    await view.user.press(view.screen.getAllByRole('button', { name: 'Cancelar nota' }).at(-1)!)

    expect(
      await view.screen.findByText('O prazo de 30 minutos para cancelar esta nota já passou.'),
    ).toBeOnTheScreen()
    expect(view.screen.getByLabelText('Justificativa').props.value).toBe('Valor digitado errado')
  })

  it('nota ja cancelada em outro lugar: a tela passa a dizer isso, com o XML a mao — TRI-041, TRI-042', async () => {
    const view = await open({ sales: [sale({ invoiceNumber: 7 })] })
    await openSale(view)
    await view.user.press(view.screen.getByRole('button', { name: 'Cancelar nota' }))
    await view.user.type(view.screen.getByLabelText('Justificativa'), 'Valor digitado errado')
    fakeApi.serve({
      'POST /vendas/sale-1/nota/cancelamento': refusal(
        'Esta venda não tem nota fiscal válida para cancelar.',
        404,
      ),
      [NOTE]: reply({ status: 'cancelled' }),
      'GET /sales': history([sale()]),
    })

    await view.user.press(view.screen.getAllByRole('button', { name: 'Cancelar nota' }).at(-1)!)

    expect(await view.screen.findByText('NFC-e cancelada.')).toBeOnTheScreen()
    expect(view.screen.getByRole('button', { name: 'XML da nota' })).toBeOnTheScreen()
    expect(view.screen.queryByRole('button', { name: 'Emitir NFC-e' })).toBeNull()
  })

  it('nota em contingencia diz que ainda falta a SEFAZ autorizar — TRI-043', async () => {
    const view = await open({ sales: [sale({ invoiceNumber: 7, isInvoiceInContingency: true })] })
    await openSale(view)

    expect(view.screen.getByText(/^Em contingência\. /)).toBeOnTheScreen()
  })
})
