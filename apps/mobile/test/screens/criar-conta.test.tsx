import CriarConta from '../../app/criar-conta'
import { fakeApi, offline, refusal, reply } from '../support/fake-api'
import { renderScreen } from '../support/render-screen'

const SESSION = {
  token: 'token-novo',
  userId: 'user-1',
  userName: 'Dona Teste',
  memberships: [{ companyId: 'company-1', companyName: 'Mercearia Teste LTDA', role: 'owner' }],
  activeCompanyId: 'company-1',
  isPlatformAdmin: false,
}

const FILLED = [
  ['Seu nome', 'Dona Teste'],
  ['E-mail', 'dona@teste.local'],
  ['Celular com DDD', '41999990000'],
  ['Senha', 'Senha-forte-123'],
  ['CNPJ', '11222333000181'],
  ['Razão social', 'Mercearia Teste LTDA'],
] as const

async function open() {
  fakeApi.on('POST /auth/signup/disponibilidade', reply({ conflicts: [] }))
  return renderScreen('criar-conta', CriarConta, { destinations: ['inicio'] })
}

async function fill({ user, screen }: Awaited<ReturnType<typeof open>>) {
  for (const [label, value] of FILLED) await user.type(screen.getByLabelText(label), value)
  await user.press(screen.getByRole('checkbox'))
}

const submit = ({ user, screen }: Awaited<ReturnType<typeof open>>) =>
  user.press(screen.getByRole('button', { name: 'Criar conta' }))

/* O que continua escrito depois de um erro: com a mascara que a tela aplica. */
function expectTypedValuesKept({ screen }: Awaited<ReturnType<typeof open>>) {
  expect(screen.getByLabelText('Seu nome').props.value).toBe('Dona Teste')
  expect(screen.getByLabelText('E-mail').props.value).toBe('dona@teste.local')
  expect(screen.getByLabelText('Celular com DDD').props.value).toBe('(41) 99999-0000')
  expect(screen.getByLabelText('Senha').props.value).toBe('Senha-forte-123')
  expect(screen.getByLabelText('CNPJ').props.value).toBe('11.222.333/0001-81')
  expect(screen.getByLabelText('Razão social').props.value).toBe('Mercearia Teste LTDA')
  expect(screen.getByRole('checkbox')).toBeChecked()
}

describe('criar conta', () => {
  it('cria a conta com o que foi digitado e entra no app', async () => {
    fakeApi.on('POST /auth/signup', reply(SESSION, 201))
    const view = await open()

    await fill(view)
    await submit(view)

    expect(await view.screen.findByText('Destino: inicio')).toBeOnTheScreen()
    expect(fakeApi.callsTo('POST /auth/signup')[0]?.body).toEqual({
      name: 'Dona Teste',
      email: 'dona@teste.local',
      phone: '41999990000',
      secret: 'Senha-forte-123',
      legalName: 'Mercearia Teste LTDA',
      cnpj: '11222333000181',
      acceptedLegalTerms: true,
    })
  })

  it('com o formulario vazio, pede o primeiro dado e nao envia nada', async () => {
    const view = await open()

    await submit(view)

    expect(view.screen.getByRole('alert')).toHaveTextContent(/nome/i)
    expect(fakeApi.callsTo('POST /auth/signup')).toHaveLength(0)
  })

  it('mostra a recusa da api em portugues e mantem o que foi digitado', async () => {
    fakeApi.on('POST /auth/signup', refusal('Não foi possível criar a conta agora.'))
    const view = await open()

    await fill(view)
    await submit(view)

    expect(await view.screen.findByText('Não foi possível criar a conta agora.')).toBeOnTheScreen()
    expectTypedValuesKept(view)
  })

  it('sem conexao, avisa em portugues e mantem o que foi digitado', async () => {
    fakeApi.on('POST /auth/signup', offline)
    const view = await open()

    await fill(view)
    await submit(view)

    expect(await view.screen.findByText(/Sem conexão com o servidor/)).toBeOnTheScreen()
    expectTypedValuesKept(view)
  })

  it('aponta no campo o e-mail que ja esta em uso, sem criar a conta', async () => {
    const view = await open()
    fakeApi.on(
      'POST /auth/signup/disponibilidade',
      reply({ conflicts: [{ field: 'email', message: 'Este e-mail já tem conta.' }] }),
    )

    await fill(view)
    await submit(view)

    expect(await view.screen.findByText('Este e-mail já tem conta.')).toBeOnTheScreen()
    expect(view.screen.getByText(/Algum dado já está em uso/)).toBeOnTheScreen()
    expect(fakeApi.callsTo('POST /auth/signup')).toHaveLength(0)
    expectTypedValuesKept(view)
  })
})
