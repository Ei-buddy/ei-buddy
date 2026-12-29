import Pdv from '../../app/(app)/pdv'
import { fakeApi, offline, refusal, reply, unreadable } from '../support/fake-api'
import { nativeAlert } from '../support/native-alert'
import { renderScreen, signIn } from '../support/render-screen'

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

const MAY_BE_RECORDED = {
  title: 'Não sabemos se a venda entrou',
  message:
    'Sem resposta. A venda pode já ter sido gravada. ' +
    'Toque em "Fechar venda" de novo: ela não entra duas vezes.',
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

async function open({ products = [RICE] } = {}) {
  await signIn()
  fakeApi.serve({
    'GET /taxas-de-recebimento': refusal('Sem tabela.', 404),
    'GET /produtos/catalogo': reply({ products, total: products.length }),
    'GET /clientes': reply({ customers: [], total: 0 }),
    /* A etapa fiscal, depois de a venda fechar: loja sem certificado. */
    'POST /vendas/notas/reconciliar': reply({}),
    'GET /empresa/credenciais-fiscais': reply({
      hasCertificate: false,
      certificateExpiresAt: null,
    }),
  })
  return renderScreen('pdv', Pdv, { destinations: ['produto-novo'] })
}

type View = Awaited<ReturnType<typeof open>>

async function addByName({ user, screen }: View) {
  await user.press(screen.getByRole('button', { name: 'Buscar' }))
  await user.press(await screen.findByText('Arroz 5kg'))
}

async function addByCode({ user, screen }: View, code: string) {
  await user.press(screen.getByRole('button', { name: 'Bipar' }))
  await user.type(screen.getByLabelText('Ou digite o código'), code)
  await user.press(screen.getByRole('button', { name: 'Usar código' }))
}

async function closeSale({ user, screen }: View) {
  await user.press(screen.getByRole('button', { name: 'Fechar venda' }))
  await user.press(screen.getByRole('button', { name: 'Fechar' }))
}

describe('PDV', () => {
  it('abre com o carrinho vazio e sem nada para fechar', async () => {
    const { screen } = await open()

    expect(screen.getByText('Nada no carrinho')).toBeOnTheScreen()
    expect(screen.getByText('Carrinho vazio')).toBeOnTheScreen()
    expect(screen.queryByRole('button', { name: 'Fechar venda' })).toBeNull()
  })

  it('numa loja sem produto, a busca diz que nao achou nenhum', async () => {
    const view = await open({ products: [] })

    await view.user.press(view.screen.getByRole('button', { name: 'Buscar' }))

    expect(await view.screen.findByText('Nenhum produto encontrado.')).toBeOnTheScreen()
  })

  it('quando a busca falha, mostra o motivo no lugar da lista', async () => {
    const view = await open()
    fakeApi.on('GET /produtos/catalogo', offline)

    await view.user.press(view.screen.getByRole('button', { name: 'Buscar' }))

    expect(await view.screen.findByText(/Sem conexão com o servidor/)).toBeOnTheScreen()
  })

  it('quando a segunda busca falha, avisa em vez de mostrar a lista antiga', async () => {
    const view = await open()
    await view.user.press(view.screen.getByRole('button', { name: 'Buscar' }))
    await view.screen.findByText('Arroz 5kg')
    fakeApi.on('GET /produtos/catalogo', offline)

    await view.user.type(view.screen.getByLabelText('Nome ou código do produto'), 'feijao')

    expect(await view.screen.findByText(/Sem conexão com o servidor/)).toBeOnTheScreen()
    expect(view.screen.queryByText('Arroz 5kg')).not.toBeOnTheScreen()
  })

  it('a ultima unidade ja saiu em outro caixa: o resumo diz o que ficou sem estoque', async () => {
    const stockWarnings = [
      { productId: 'product-1', description: 'Arroz 5kg', requested: 1, available: 0 },
    ]
    fakeApi.on('POST /sales', reply({ ...SALE, stockWarnings }, 201))
    const view = await open()

    await addByName(view)
    await closeSale(view)

    expect(await view.screen.findByText('Venda 1')).toBeOnTheScreen()
    expect(view.screen.getByText(/Arroz 5kg \(vendeu 1, havia 0\)/)).toBeOnTheScreen()
  })

  it('fecha a primeira venda em dinheiro e mostra o resumo', async () => {
    fakeApi.on('POST /sales', reply(SALE, 201))
    const view = await open()

    await addByName(view)
    expect(view.screen.getByText('1 item')).toBeOnTheScreen()
    await view.user.press(view.screen.getByLabelText('Aumentar Arroz 5kg'))
    expect(view.screen.getByText('2 itens')).toBeOnTheScreen()
    await view.user.press(view.screen.getByLabelText('Diminuir Arroz 5kg'))
    await closeSale(view)

    expect(await view.screen.findByText('Venda 1')).toBeOnTheScreen()
    expect(view.screen.getByText('Nada no carrinho')).toBeOnTheScreen()
    expect(await view.screen.findByText('Nenhum certificado digital cadastrado')).toBeOnTheScreen()
    /* So o que o servidor grava: um campo novo no pedido nao quebra o teste. */
    expect(fakeApi.callsTo('POST /sales')[0]?.body).toMatchObject({
      items: [{ productId: 'product-1', quantity: 1, unitPriceCents: 2890 }],
      payments: [{ method: 'cash', amountCents: 2890 }],
    })
  })

  it.each([
    [
      'a api recusa',
      refusal('Caixa fechado. Abra o caixa para vender.'),
      {
        title: 'Não deu para fechar',
        message:
          'Caixa fechado. Abra o caixa para vender.\n\nO carrinho continua aqui. Tente de novo.',
      },
    ],
    ['sem conexao', offline, MAY_BE_RECORDED],
    /* A venda entrou e a resposta veio cortada — TRI-017. */
    ['a resposta chega ilegivel', unreadable(201), MAY_BE_RECORDED],
  ])(
    'quando %s, avisa em portugues, mantem o carrinho e reenvia a mesma venda',
    async (_, answer, warning) => {
      fakeApi.on('POST /sales', answer)
      const view = await open()
      await addByName(view)
      await view.user.type(view.screen.getByLabelText('Valor recebido em dinheiro'), '50,00')

      await closeSale(view)

      expect(nativeAlert.last()).toEqual(warning)
      expect(view.screen.getByText('Arroz 5kg')).toBeOnTheScreen()
      expect(view.screen.getByLabelText('Valor recebido em dinheiro').props.value).toBe('50,00')

      await closeSale(view)

      const [first, second] = fakeApi.callsTo('POST /sales')
      expect(first?.headers['idempotency-key']).toBeTruthy()
      expect(second?.headers['idempotency-key']).toBe(first?.headers['idempotency-key'])
    },
  )

  it('nao fecha quando o dinheiro recebido nao cobre o total', async () => {
    const view = await open()
    await addByName(view)

    await view.user.type(view.screen.getByLabelText('Valor recebido em dinheiro'), '10,00')
    await view.user.press(view.screen.getByRole('button', { name: 'Fechar venda' }))

    expect(nativeAlert.last()?.message).toMatch(/O valor recebido é menor que o total/)
    expect(fakeApi.callsTo('POST /sales')).toHaveLength(0)
  })

  it('no fiado sem cliente, pede o cliente antes de fechar', async () => {
    const view = await open()
    await addByName(view)

    await view.user.press(view.screen.getByRole('button', { name: 'Fiado' }))
    await view.user.press(view.screen.getByRole('button', { name: 'Fechar venda' }))

    expect(await view.screen.findByText('Escolher cliente')).toBeOnTheScreen()
    expect(await view.screen.findByText('Nenhum cliente encontrado.')).toBeOnTheScreen()
    expect(fakeApi.callsTo('POST /sales')).toHaveLength(0)
  })

  it('poe no carrinho o produto do codigo digitado', async () => {
    fakeApi.on('GET /produtos/codigo-de-barras/7891234567895', reply(RICE))
    const view = await open()

    await view.user.press(view.screen.getByRole('button', { name: 'Bipar' }))
    expect(view.screen.getByText('Câmera bloqueada')).toBeOnTheScreen()
    await view.user.type(view.screen.getByLabelText('Ou digite o código'), '7891234567895')
    await view.user.press(view.screen.getByRole('button', { name: 'Usar código' }))

    expect(await view.screen.findByText('Arroz 5kg')).toBeOnTheScreen()
    expect(view.screen.getByRole('button', { name: 'Fechar venda' })).toBeOnTheScreen()
  })

  it('oferece cadastrar o codigo que a loja nao tem', async () => {
    fakeApi.on('GET /produtos/codigo-de-barras/7891234567895', refusal('Nao achei.', 404))
    const view = await open()

    await addByCode(view, '7891234567895')

    expect(nativeAlert.last()?.title).toBe('Produto não cadastrado')
    await nativeAlert.tap('Cadastrar')
    expect(view.screen.getByText('Destino: produto-novo')).toBeOnTheScreen()
  })

  it('quando nao da para consultar o codigo, avisa e nao muda o carrinho', async () => {
    fakeApi.on('GET /produtos/codigo-de-barras/7891234567895', offline)
    const view = await open()

    await addByCode(view, '7891234567895')

    expect(nativeAlert.last()).toEqual({
      title: 'Não deu para ler',
      message: 'Sem conexão com o servidor. Verifique a internet e tente de novo.',
    })
    expect(view.screen.getByText('Nada no carrinho')).toBeOnTheScreen()
  })
})
