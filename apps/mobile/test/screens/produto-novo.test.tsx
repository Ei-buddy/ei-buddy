import ProdutoNovo from '../../app/(app)/produto-novo'
import { fakeApi, offline, refusal, reply } from '../support/fake-api'
import { nativeAlert } from '../support/native-alert'
import { HEADER_ROUTES, renderScreen, signIn } from '../support/render-screen'

async function open({ params = '' } = {}) {
  await signIn()
  fakeApi.serve({
    ...HEADER_ROUTES,
    'GET /produtos/sugestoes': reply({ categories: [], suppliers: [] }),
    'GET /custos-variaveis': reply({ variableCosts: [] }),
  })
  return renderScreen('produto-novo', ProdutoNovo, { params })
}

async function fill({ user, screen }: Awaited<ReturnType<typeof open>>) {
  await user.type(screen.getByLabelText('Descrição'), 'Arroz 5kg')
  await user.type(screen.getByLabelText('Preço de venda'), '28,90')
  await user.type(screen.getByLabelText('Preço de custo'), '20,00')
  await user.type(screen.getByLabelText('Estoque inicial'), '5')
}

const submit = ({ user, screen }: Awaited<ReturnType<typeof open>>) =>
  user.press(screen.getByRole('button', { name: 'Cadastrar' }))

function expectTypedValuesKept({ screen }: Awaited<ReturnType<typeof open>>) {
  expect(screen.getByLabelText('Descrição').props.value).toBe('Arroz 5kg')
  expect(screen.getByLabelText('Preço de venda').props.value).toBe('28,90')
  expect(screen.getByLabelText('Preço de custo').props.value).toBe('20,00')
  expect(screen.getByLabelText('Estoque inicial').props.value).toBe('5')
}

describe('primeiro produto', () => {
  it('cadastra em centavos, confirma e volta', async () => {
    fakeApi.on('POST /produtos', reply({ id: 'product-1' }, 201))
    const view = await open()

    await fill(view)
    expect(view.screen.getByText(/Margem .* de R\$\s8,90 por unidade/)).toBeOnTheScreen()
    await submit(view)

    expect(nativeAlert.last()).toEqual({ title: 'Produto cadastrado', message: 'Arroz 5kg' })
    expect(fakeApi.callsTo('POST /produtos')[0]?.body).toEqual({
      description: 'Arroz 5kg',
      unitOfMeasure: 'un',
      salePriceCents: 2890,
      costPriceCents: 2000,
      stock: 5,
      minStock: 0,
    })
    await nativeAlert.tap('OK')
    expect(view.screen.getByText('Destino: index')).toBeOnTheScreen()
  })

  it('vindo do leitor, abre vazio e com o codigo lido', async () => {
    const { screen } = await open({ params: '?ean=7891234567895' })

    expect(screen.getByText('Código 7891234567895')).toBeOnTheScreen()
    expect(screen.getByLabelText('Descrição').props.value).toBe('')
    expect(screen.getByLabelText('Preço de venda').props.value).toBe('')
    expect(screen.queryByText(/Margem/)).toBeNull()
  })

  it('com o formulario vazio, pede a descrição e não envia nada', async () => {
    const view = await open()

    await submit(view)

    expect(view.screen.getByRole('alert')).toHaveTextContent(
      'Descreva o produto para poder cadastrar.',
    )
    expect(fakeApi.callsTo('POST /produtos')).toHaveLength(0)
  })

  it.each([
    [
      'a api recusa',
      refusal('Já existe um produto com este código de barras.', 409),
      'Já existe um produto com este código de barras.',
    ],
    ['sem conexao', offline, 'Sem conexão com o servidor. Verifique a internet e tente de novo.'],
  ])('quando %s, avisa em portugues e mantem o que foi digitado', async (_, answer, message) => {
    fakeApi.on('POST /produtos', answer)
    const view = await open()

    await fill(view)
    await submit(view)

    expect(await view.screen.findByText(message)).toBeOnTheScreen()
    expectTypedValuesKept(view)
  })
})
