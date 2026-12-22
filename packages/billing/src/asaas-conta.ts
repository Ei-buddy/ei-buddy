import { ErroDeIntegracao } from '@na-regua/contracts'
import { URLS_DO_ASAAS, type AmbienteAsaas } from './asaas-subscription-provider.js'

/**
 * A nossa conta no Asaas pronta para cobrar a mensalidade — NR-263.
 *
 * Ligar a cobranca pedia quatro coisas feitas a mao no painel do Asaas: o
 * webhook (endereco, token e quatro eventos marcados), a chave Pix e a
 * conferencia do cadastro. Qualquer uma esquecida so apareceria depois, com um
 * lojista que pagou e continuou bloqueado. Aqui o deploy faz e confere.
 *
 * Nada disto passa por `SubscriptionProvider`: e operacao da CONTA, e nao da
 * assinatura de uma loja.
 */

/** Os avisos que `readWebhook` entende. Outro so ocuparia a fila. */
export const EVENTOS_DA_MENSALIDADE = [
  'PAYMENT_CONFIRMED',
  'PAYMENT_RECEIVED',
  'PAYMENT_OVERDUE',
  'SUBSCRIPTION_DELETED',
] as const

const NOME_DO_WEBHOOK = 'EiBuddy — mensalidade'

export type ContaAsaas = {
  /** O que a conta ainda nao tem aprovado. Vazio = pode cobrar. */
  pendenciasDoCadastro(): Promise<readonly string[]>
  /** Garante uma chave Pix ativa — sem ela, o QR da fatura demora ou nao sai. */
  garantirChavePix(): Promise<'ja-existia' | 'criada'>
  /** Cadastra o webhook da mensalidade, ou acerta o que ja existe. */
  garantirWebhook(entrada: {
    readonly url: string
    readonly authToken: string
    /** Para onde o Asaas escreve quando a fila dele para. */
    readonly email: string
  }): Promise<{ readonly desfecho: 'criado' | 'atualizado'; readonly estavaParado: boolean }>
  /** Tira o webhook deste endereco. `false` quando nao havia. So o ensaio usa. */
  removerWebhook(url: string): Promise<boolean>
  /**
   * Simula o pagamento de uma fatura — so existe no SANDBOX, e a producao e
   * recusada aqui, antes da rede. Nenhum dinheiro se move.
   */
  simularPagamento(invoiceId: string): Promise<void>
}

/**
 * O ambiente que a propria chave declara: `$aact_prod_` ou `$aact_hmlg_`.
 * `null` para chave antiga, de antes do prefixo (marco de 2025).
 */
export function ambienteDaChave(apiKey: string): AmbienteAsaas | null {
  if (apiKey.startsWith('$aact_prod_')) return 'producao'
  if (apiKey.startsWith('$aact_hmlg_')) return 'sandbox'
  return null
}

export function criarContaAsaas(opcoes: {
  readonly ambiente: AmbienteAsaas
  readonly apiKey: string
  readonly fetch?: typeof globalThis.fetch
  readonly timeoutMs?: number
}): ContaAsaas {
  const buscar = opcoes.fetch ?? globalThis.fetch

  async function chamar(
    operacao: string,
    caminho: string,
    init: { readonly method: string; readonly body?: unknown } = { method: 'GET' },
  ): Promise<Record<string, unknown>> {
    const pedir = () =>
      buscar(`${URLS_DO_ASAAS[opcoes.ambiente]}${caminho}`, {
        method: init.method,
        headers: { access_token: opcoes.apiKey, 'content-type': 'application/json' },
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
        signal: AbortSignal.timeout(opcoes.timeoutMs ?? 15_000),
      })
    let resposta: Response
    try {
      /*
       * LEITURA que cai na rede tenta mais uma vez — NR-266. A primeira chamada
       * de um container que acabou de subir estourou o tempo na dev, com as
       * seguintes normais, e o deploy saiu com um erro que nao existia. Escrita
       * nao repete: o pedido pode ter chegado, e viraria um segundo webhook.
       */
      resposta = await pedir().catch((erro: unknown) => {
        if (init.method !== 'GET') throw erro
        return pedir()
      })
    } catch (erro) {
      throw new ErroDeIntegracao(`O Asaas nao respondeu (${operacao}).`, {
        provedor: 'asaas',
        operacao,
        resposta: erro instanceof Error ? erro.message : String(erro),
      })
    }
    const corpo = (await resposta.json().catch(() => ({}))) as Record<string, unknown>
    if (!resposta.ok) {
      throw new ErroDeIntegracao(
        resposta.status === 401
          ? 'O Asaas nao aceitou a chave.'
          : `O Asaas recusou: ${descricaoDoErro(corpo) ?? `HTTP ${resposta.status}`}`,
        { provedor: 'asaas', operacao, status: resposta.status, resposta: corpo },
      )
    }
    return corpo
  }

  const lista = (corpo: Record<string, unknown>): Record<string, unknown>[] =>
    Array.isArray(corpo.data) ? (corpo.data as Record<string, unknown>[]) : []

  return {
    pendenciasDoCadastro: async () => {
      const situacao = await chamar('situacao da conta', '/myAccount/status/')
      return Object.entries(NOME_DA_ETAPA)
        .filter(([campo]) => typeof situacao[campo] === 'string' && situacao[campo] !== 'APPROVED')
        .map(([campo, nome]) => `${nome} (${String(situacao[campo])})`)
    },

    garantirChavePix: async () => {
      const ativas = lista(await chamar('chaves Pix', '/pix/addressKeys?status=ACTIVE&limit=1'))
      if (ativas.length > 0) return 'ja-existia'
      /* Pela API so da para criar chave aleatoria, e e a que serve: nao expoe
         CNPJ nem telefone de ninguem no comprovante do lojista. */
      await chamar('criar chave Pix', '/pix/addressKeys', { method: 'POST', body: { type: 'EVP' } })
      return 'criada'
    },

    garantirWebhook: async ({ url, authToken, email }) => {
      const existentes = lista(await chamar('listar webhooks', '/webhooks?limit=100'))
      const atual = existentes.find((w) => w.url === url)
      const corpo = {
        name: NOME_DO_WEBHOOK,
        url,
        email,
        enabled: true,
        interrupted: false,
        apiVersion: 3,
        authToken,
        /* Em ordem: "vencida" chegando depois de "paga" deixaria a loja que
           pagou constando como devedora. */
        sendType: 'SEQUENTIALLY',
        events: [...EVENTOS_DA_MENSALIDADE],
      }

      if (atual === undefined) {
        await chamar('criar webhook', '/webhooks', { method: 'POST', body: corpo })
        return { desfecho: 'criado', estavaParado: false }
      }
      /* Sempre regrava: o Asaas nao devolve o token guardado, entao nao da para
         saber se ele ainda e o do servidor. Token trocado de um lado so e todo
         aviso recusado com 401 — ate a fila parar. */
      await chamar('atualizar webhook', `/webhooks/${encodeURIComponent(String(atual.id))}`, {
        method: 'PUT',
        body: corpo,
      })
      return {
        desfecho: 'atualizado',
        estavaParado: atual.interrupted === true || atual.enabled === false,
      }
    },

    removerWebhook: async (url) => {
      const existentes = lista(await chamar('listar webhooks', '/webhooks?limit=100'))
      const atual = existentes.find((w) => w.url === url)
      if (atual === undefined) return false
      await chamar('remover webhook', `/webhooks/${encodeURIComponent(String(atual.id))}`, {
        method: 'DELETE',
      })
      return true
    },

    simularPagamento: async (invoiceId) => {
      if (opcoes.ambiente !== 'sandbox') {
        throw new Error('Pagamento simulado so existe no sandbox do Asaas.')
      }
      await chamar(
        'simular pagamento',
        `/sandbox/payment/${encodeURIComponent(invoiceId)}/confirm`,
        { method: 'POST', body: {} },
      )
    },
  }
}

const NOME_DA_ETAPA: Readonly<Record<string, string>> = {
  commercialInfo: 'dados comerciais',
  bankAccountInfo: 'conta bancaria',
  documentation: 'documentos',
  general: 'aprovacao geral',
}

/** `errors[0].description`, que e onde o Asaas explica a recusa. */
function descricaoDoErro(corpo: Record<string, unknown>): string | undefined {
  const erros = Array.isArray(corpo.errors) ? (corpo.errors as Record<string, unknown>[]) : []
  const descricao = erros[0]?.description
  return typeof descricao === 'string' && descricao !== '' ? descricao : undefined
}
