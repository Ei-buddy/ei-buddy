import { ErroDeIntegracao, motivoDoErro } from '@na-regua/contracts'
import type { ContaAsaas } from '@na-regua/billing'
import type { EnvioDeEmail } from '@na-regua/email'

/**
 * O que depende de TERCEIROS esta de pe? — NR-263.
 *
 * Roda no fim de cada deploy, dentro do container que acabou de subir, e sob
 * demanda pelo workflow "Conferir integracoes — VPS". Nasceu de dois casos:
 *
 * - a senha de app do Gmail foi revogada, e nenhum e-mail saiu de producao por
 *   semanas (nova senha, chamado) sem ninguem saber;
 * - ligar a cobranca pedia quatro passos a mao no painel do Asaas, e esquecer
 *   um so apareceria quando um lojista pagasse e continuasse bloqueado.
 *
 * Os da cobranca ele FAZ (webhook, chave Pix), e nao so confere. Nada daqui
 * leva segredo, endereco de e-mail ou dado de loja.
 */
export type Achado = {
  readonly nivel: 'ok' | 'aviso' | 'erro'
  readonly titulo: string
  readonly detalhe: string
}

export type ConferenciaDeps = {
  readonly producao: boolean
  readonly email: Pick<EnvioDeEmail, 'mode' | 'conferir'>
  readonly mensalidade:
    | { readonly ligada: false; readonly falta: string }
    | {
        readonly ligada: true
        readonly ambiente: 'sandbox' | 'producao'
        /** O ambiente que a propria chave declara; nulo para chave antiga. */
        readonly ambienteDaChave: 'sandbox' | 'producao' | null
        readonly conta: Pick<
          ContaAsaas,
          'pendenciasDoCadastro' | 'garantirChavePix' | 'garantirWebhook'
        >
        readonly webhook: { readonly url: string; readonly authToken: string } | null
        readonly emailDeAlerta: string
        /** "16 dias de teste, aviso 6 antes, ..." — o que esta valendo. */
        readonly prazos: string
      }
}

export async function conferirIntegracoes(deps: ConferenciaDeps): Promise<readonly Achado[]> {
  return [await conferirEmail(deps), ...(await conferirMensalidade(deps))]
}

async function conferirEmail(deps: ConferenciaDeps): Promise<Achado> {
  const r = await deps.email.conferir()
  if (r.ok) return { nivel: 'ok', titulo: 'E-mail', detalhe: 'O servidor SMTP aceitou o login.' }

  const nivel = deps.producao ? 'erro' : 'aviso'
  if (/535|BadCredentials|Username and Password/iu.test(r.reason)) {
    return {
      nivel,
      titulo: 'Senha do e-mail recusada',
      detalhe:
        'O Gmail recusou o login: a senha de app em SMTP_PASSWORD nao vale mais, e NENHUM e-mail sai ' +
        '(nova senha, chamado, mensalidade). Gere uma senha de app nova na conta do remetente, troque o ' +
        'secret SMTP_PASSWORD do Environment e rode o deploy de novo.',
    }
  }
  return {
    nivel,
    titulo: deps.email.mode === 'log' ? 'E-mail desligado' : 'E-mail nao conecta',
    detalhe: r.reason,
  }
}

async function conferirMensalidade(deps: ConferenciaDeps): Promise<readonly Achado[]> {
  const m = deps.mensalidade
  if (!m.ligada) {
    return [
      { nivel: 'aviso', titulo: 'Cobranca da mensalidade desligada', detalhe: `Falta ${m.falta}.` },
    ]
  }

  if (m.ambienteDaChave !== null && m.ambienteDaChave !== m.ambiente) {
    return [
      {
        nivel: 'erro',
        titulo: 'Chave do Asaas de outro ambiente',
        detalhe:
          `A chave e de ${m.ambienteDaChave}, e o servidor usa ${m.ambiente}: toda chamada volta ` +
          'recusada. Acerte a variable ASAAS_AMBIENTE ou troque a chave.',
      },
    ]
  }

  const achados: Achado[] = []
  const tentar = async (titulo: string, passo: () => Promise<Achado>): Promise<boolean> => {
    try {
      achados.push(await passo())
      return true
    } catch (erro) {
      achados.push({ nivel: 'erro', titulo, detalhe: explicar(erro) })
      return !(erro instanceof ErroDeIntegracao && erro.status === 401)
    }
  }

  const chaveVale = await tentar('Conta do Asaas', async () => {
    const pendencias = await m.conta.pendenciasDoCadastro()
    return pendencias.length === 0
      ? { nivel: 'ok', titulo: 'Conta do Asaas', detalhe: 'Chave aceita e cadastro aprovado.' }
      : {
          nivel: 'aviso',
          titulo: 'Conta do Asaas com pendencia',
          detalhe: `Chave aceita, mas falta aprovar no painel do Asaas: ${pendencias.join(', ')}.`,
        }
  })
  /* Chave recusada: os passos seguintes so repetiriam o mesmo erro. */
  if (!chaveVale) return achados

  await tentar('Chave Pix da mensalidade', async () => ({
    nivel: 'ok',
    titulo: 'Chave Pix da mensalidade',
    detalhe:
      (await m.conta.garantirChavePix()) === 'criada'
        ? 'A conta nao tinha chave Pix ativa; uma aleatoria foi criada.'
        : 'Ha chave Pix ativa.',
  }))

  if (m.webhook === null) {
    achados.push({
      /* Na VM de teste a api nao tem endereco publico, e e esperado. */
      nivel: m.ambiente === 'producao' ? 'erro' : 'aviso',
      titulo: 'Avisos do Asaas desligados',
      detalhe:
        'Falta ASAAS_WEBHOOK_BASE_URL (o endereco https publico da api) ou ' +
        'ASAAS_WEBHOOK_AUTH_TOKEN: o Asaas nao tem como avisar. O pagamento so e visto pela ' +
        'tela aberta ou na varredura do dia seguinte.',
    })
  } else {
    const webhook = m.webhook
    await tentar('Avisos do Asaas', async () => {
      const r = await m.conta.garantirWebhook({ ...webhook, email: m.emailDeAlerta })
      return {
        nivel: 'ok',
        titulo: 'Avisos do Asaas',
        detalhe:
          (r.desfecho === 'criado' ? 'Webhook cadastrado' : 'Webhook conferido') +
          (r.estavaParado ? ' — a fila estava parada e foi religada.' : '.'),
      }
    })
  }

  if (achados.some((a) => a.nivel === 'erro')) return achados
  return [
    ...achados,
    m.ambiente === 'sandbox' && deps.producao
      ? {
          nivel: 'aviso',
          titulo: 'Cobranca em modo de TESTE',
          detalhe: `Asaas de sandbox em producao: ninguem consegue pagar de verdade. ${m.prazos}.`,
        }
      : {
          nivel: 'ok',
          titulo: 'Cobranca da mensalidade ligada',
          detalhe: `Asaas de ${m.ambiente}. ${m.prazos}.`,
        },
  ]
}

function explicar(erro: unknown): string {
  if (erro instanceof ErroDeIntegracao && erro.status === 401) {
    return 'O Asaas nao aceitou a chave. Confira o secret ASAAS_API_KEY do Environment (chave copiada inteira, comecando com $aact_) e rode o deploy de novo.'
  }
  return motivoDoErro(erro)
}
