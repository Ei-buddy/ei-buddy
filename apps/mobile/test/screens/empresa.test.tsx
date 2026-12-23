import Empresa from '../../app/(app)/empresa'
import { fakeApi, offline, refusal, reply } from '../support/fake-api'
import { nativeAlert } from '../support/native-alert'
import { HEADER_ROUTES, renderScreen, signIn } from '../support/render-screen'

/* A loja como sai do cadastro: so CNPJ e razao social. */
const NEW_COMPANY = {
  cnpj: '11222333000181',
  legalName: 'Mercearia Teste LTDA',
  tradeName: 'Mercearia Teste',
  phone: '',
  stateRegistration: null,
  municipalRegistration: null,
  businessSegment: null,
  nationalServiceCode: null,
  issRatePercent: null,
  address: {
    zipCode: null,
    street: null,
    number: null,
    complement: null,
    district: null,
    city: null,
    state: null,
  },
}

async function open() {
  await signIn()
  fakeApi.serve({
    ...HEADER_ROUTES,
    'GET /empresa/credenciais-fiscais': reply({
      hasCertificate: false,
      certificateExpiresAt: null,
    }),
    'GET /auth/telefone': reply({ phone: null }),
  })
  return renderScreen('empresa', Empresa)
}

/** Preenche o que falta a uma loja nova: endereco e contato. */
async function complete({ user, screen }: Awaited<ReturnType<typeof open>>) {
  await user.press(screen.getByRole('button', { name: 'Endereço' }))
  await user.type(screen.getByLabelText('Logradouro'), 'Rua das Flores')
  await user.type(screen.getByLabelText('Cidade'), 'Curitiba')
  await user.type(screen.getByLabelText('UF'), 'pr')
  await user.press(screen.getByRole('button', { name: 'Contato' }))
  await user.type(screen.getByLabelText('DDD'), '41')
  await user.type(screen.getByLabelText('Celular / WhatsApp'), '999990000')
}

const save = ({ user, screen }: Awaited<ReturnType<typeof open>>) =>
  user.press(screen.getByRole('button', { name: 'Salvar alterações' }))

function expectTypedValuesKept({ screen }: Awaited<ReturnType<typeof open>>) {
  expect(screen.getByLabelText('Logradouro').props.value).toBe('Rua das Flores')
  expect(screen.getByLabelText('Cidade').props.value).toBe('Curitiba')
  expect(screen.getByLabelText('UF').props.value).toBe('PR')
  expect(screen.getByLabelText('DDD').props.value).toBe('41')
  expect(screen.getByLabelText('Celular / WhatsApp').props.value).toBe('99999-0000')
}

describe('empresa', () => {
  it('numa loja recem-criada, mostra o que falta como não informado', async () => {
    fakeApi.on('GET /empresa', reply(NEW_COMPANY))
    const { screen } = await open()

    expect(await screen.findByLabelText('Razão social')).toBeOnTheScreen()
    expect(screen.getByLabelText('CNPJ').props.value).toBe('11.222.333/0001-81')
    for (const name of ['Endereço', 'Contato']) {
      expect(screen.getByRole('button', { name })).toHaveTextContent(`${name}não informado⌄`)
    }
  })

  it('completa o cadastro e grava', async () => {
    fakeApi.on('GET /empresa', reply(NEW_COMPANY))
    fakeApi.on('PUT /empresa', reply(NEW_COMPANY))
    const view = await open()
    await view.screen.findByLabelText('Razão social')

    await complete(view)
    await save(view)

    expect(nativeAlert.last()).toEqual({ title: 'Salvo', message: 'Dados da empresa atualizados.' })
    expect(fakeApi.callsTo('PUT /empresa')[0]?.body).toEqual({
      legalName: 'Mercearia Teste LTDA',
      tradeName: 'Mercearia Teste',
      phone: '41999990000',
      address: { street: 'Rua das Flores', city: 'Curitiba', state: 'PR' },
    })
  })

  it('quando não consegue carregar, mostra o motivo em vez do formulario', async () => {
    fakeApi.on('GET /empresa', refusal('Não foi possível abrir os dados da loja.', 500))
    const { screen } = await open()

    expect(await screen.findByText('Não foi possível abrir os dados da loja.')).toBeOnTheScreen()
    expect(screen.queryByRole('button', { name: 'Salvar alterações' })).toBeNull()
  })

  it.each([
    [
      'a api recusa',
      refusal('Informe um telefone válido com DDD.'),
      'Informe um telefone válido com DDD.',
    ],
    ['sem conexao', offline, 'Sem conexão com o servidor. Verifique a internet e tente de novo.'],
  ])('quando %s, avisa em portugues e mantem o que foi digitado', async (_, answer, message) => {
    fakeApi.on('GET /empresa', reply(NEW_COMPANY))
    fakeApi.on('PUT /empresa', answer)
    const view = await open()
    await view.screen.findByLabelText('Razão social')

    await complete(view)
    await save(view)

    expect(nativeAlert.last()).toEqual({ title: 'Não deu certo', message })
    expectTypedValuesKept(view)
  })
})
