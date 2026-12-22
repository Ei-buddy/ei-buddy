import { ErroDeIntegracao } from '@na-regua/contracts'
import { describe, expect, it } from 'vitest'
import { conferirIntegracoes, type ConferenciaDeps } from './conferir-integracoes.js'

type Ligada = Extract<ConferenciaDeps['mensalidade'], { ligada: true }>

const EMAIL_OK: ConferenciaDeps['email'] = { mode: 'smtp', conferir: async () => ({ ok: true }) }

function mensalidade(over: Partial<Ligada> = {}, conta: Partial<Ligada['conta']> = {}): Ligada {
  return {
    ligada: true,
    ambiente: 'producao',
    ambienteDaChave: 'producao',
    conta: {
      pendenciasDoCadastro: async () => [],
      garantirChavePix: async () => 'ja-existia',
      garantirWebhook: async () => ({ desfecho: 'criado', estavaParado: false }),
      ...conta,
    },
    webhook: { url: 'https://api.exemplo.com.br/webhooks/asaas/plataforma', authToken: 't' },
    emailDeAlerta: 'alerta@exemplo.com.br',
    prazos: '16 dias de teste',
    ...over,
  }
}

const conferir = (over: Partial<ConferenciaDeps> = {}) =>
  conferirIntegracoes({ producao: true, email: EMAIL_OK, mensalidade: mensalidade(), ...over })

const niveis = (a: Awaited<ReturnType<typeof conferir>>) => a.map((x) => `${x.nivel}: ${x.titulo}`)

describe('e-mail', () => {
  it('senha de app revogada: diz a causa e o que fazer', async () => {
    const [email] = await conferir({
      email: {
        mode: 'smtp',
        conferir: async () => ({
          ok: false,
          reason: 'Invalid login: 535-5.7.8 Username and Password not accepted.',
        }),
      },
    })
    expect(email).toMatchObject({ nivel: 'erro', titulo: 'Senha do e-mail recusada' })
    expect(email?.detalhe).toMatch(/SMTP_PASSWORD/u)
  })

  it('sem SMTP fora de producao e so aviso', async () => {
    const [email] = await conferir({
      producao: false,
      email: { mode: 'log', conferir: async () => ({ ok: false, reason: 'sem SMTP' }) },
    })
    expect(email).toMatchObject({ nivel: 'aviso', titulo: 'E-mail desligado' })
  })
})

describe('mensalidade', () => {
  it('sem a chave: desligada, e diz o que falta', async () => {
    const r = await conferir({ mensalidade: { ligada: false, falta: 'o secret ASAAS_API_KEY' } })
    expect(r[1]).toMatchObject({ nivel: 'aviso', detalhe: 'Falta o secret ASAAS_API_KEY.' })
  })

  it('tudo certo: conta, Pix, webhook e a cobranca ligada', async () => {
    expect(niveis(await conferir())).toEqual([
      'ok: E-mail',
      'ok: Conta do Asaas',
      'ok: Chave Pix da mensalidade',
      'ok: Avisos do Asaas',
      'ok: Cobranca da mensalidade ligada',
    ])
  })

  it('chave de outro ambiente para antes de falar com o Asaas', async () => {
    let chamou = false
    const r = await conferir({
      mensalidade: mensalidade(
        { ambienteDaChave: 'sandbox' },
        {
          pendenciasDoCadastro: async () => {
            chamou = true
            return []
          },
        },
      ),
    })
    expect(niveis(r)).toEqual(['ok: E-mail', 'erro: Chave do Asaas de outro ambiente'])
    expect(chamou).toBe(false)
  })

  it('chave recusada nao repete o mesmo erro tres vezes', async () => {
    const r = await conferir({
      mensalidade: mensalidade(
        {},
        {
          pendenciasDoCadastro: async () => {
            throw new ErroDeIntegracao('x', { provedor: 'asaas', operacao: 'y', status: 401 })
          },
        },
      ),
    })
    expect(niveis(r)).toEqual(['ok: E-mail', 'erro: Conta do Asaas'])
    expect(r[1]?.detalhe).toMatch(/ASAAS_API_KEY/u)
  })

  it('webhook que falha e erro, e a cobranca NAO e dada como ligada', async () => {
    const r = await conferir({
      mensalidade: mensalidade(
        {},
        {
          garantirWebhook: async () => {
            throw new Error('Asaas recusou: Token fraco.')
          },
        },
      ),
    })
    expect(niveis(r)).toContain('erro: Avisos do Asaas')
    expect(niveis(r).join()).not.toContain('ligada')
  })

  /* Em producao e pagamento que ninguem ve ate o dia seguinte. Na VM de teste a
     api nao tem endereco publico, e e o esperado — NR-266. */
  it.each([
    ['producao', 'erro'],
    ['sandbox', 'aviso'],
  ] as const)('sem endereco publico, com Asaas de %s: %s', async (ambiente, nivel) => {
    const r = await conferir({
      producao: ambiente === 'producao',
      mensalidade: mensalidade({ ambiente, ambienteDaChave: ambiente, webhook: null }),
    })
    const avisos = r.find((a) => a.titulo === 'Avisos do Asaas desligados')
    expect(avisos?.nivel).toBe(nivel)
    expect(avisos?.detalhe).toContain('ASAAS_WEBHOOK_BASE_URL')
  })

  it('sandbox em producao avisa que ninguem consegue pagar', async () => {
    const r = await conferir({
      mensalidade: mensalidade({ ambiente: 'sandbox', ambienteDaChave: 'sandbox' }),
    })
    expect(r.at(-1)).toMatchObject({ nivel: 'aviso', titulo: 'Cobranca em modo de TESTE' })
  })
})
