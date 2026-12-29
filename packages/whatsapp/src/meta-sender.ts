import { createHmac, timingSafeEqual } from 'node:crypto'
import { ErroDeIntegracao } from '@na-regua/contracts'
import type {
  FailedDelivery,
  InboundMessage,
  InboundReadResult,
  SendMediaRequest,
  SendResult,
  SendTextRequest,
} from '@na-regua/contracts'

/**
 * Remetente Meta Cloud API — NR-046, ADR-0014, DEC-016.
 *
 * Satisfaz `MessageSender` (declarada em `core`) estruturalmente: a regra de
 * fronteira proibe `whatsapp` de importar `core`, entao o vocabulario vem de
 * `contracts` — mesmo desenho do gateway de pagamento e do emissor fiscal.
 *
 * ## Um numero, e nao um por loja
 *
 * A WABA e da PLATAFORMA (ADR-0014): um `phone-number-id`, um token. Nao ha
 * credencial por empresa aqui, e e por isso que o adapter nao tem porta de
 * credenciais como o do Asaas. Quem separa as lojas e o `peer` — o numero de
 * quem mandou —, resolvido em `core` (ADR-0012).
 *
 * ## O adapter nao interpreta
 *
 * Ele nao decide se o numero esta vinculado (RF-094/095) nem se o texto e um
 * pedido de opt-out. As duas coisas dependem de cadastro, que e de `core`, e a
 * RF-095 exige que numero nao vinculado seja ignorado SEM REVELAR INFORMACAO —
 * ou seja, quem responde nao pode ser o adapter.
 */

export type MetaOptions = {
  /** `WHATSAPP_PHONE_NUMBER_ID` — o identificador Graph do nosso numero. */
  readonly phoneNumberId: string
  /** `WHATSAPP_API_TOKEN` — o Bearer permanente do system user. */
  readonly apiToken: string
  /**
   * `WHATSAPP_WEBHOOK_SECRET` — o App Secret, para conferir o HMAC.
   *
   * Sem ele o adapter recusa TODO webhook, em vez de aceitar sem conferir.
   * Configuracao faltando nao pode virar porta aberta.
   */
  readonly webhookSecret?: string
  readonly fetch?: typeof globalThis.fetch
  readonly timeoutMs?: number
  /** Sem barra no fim. So muda para falar com o Fake WhatsApp (NR-418). */
  readonly baseUrl?: string
  /** Versao do Graph. Fixada por quem compoe, para nao mudar sozinha. */
  readonly versao?: string
}

export const ENDERECO_DA_META = 'https://graph.facebook.com'
export const VERSAO_DA_META = 'v25.0'
const TIMEOUT_PADRAO_MS = 15_000

/**
 * Os codigos de erro da Meta que sao RECUSA, e nao falha.
 *
 * Cada um vira uma razao do nosso vocabulario. O que nao estiver aqui LANCA:
 * token invalido e provedor fora do ar sao trabalho para retentar, e traduzi-
 * los em "recusado" faria a fila desistir de uma mensagem que sairia na
 * proxima tentativa.
 *
 * `131047` e o mais importante: passou a janela de 24h desde a ultima mensagem
 * do cliente, e fora dela so modelo aprovado sai. Nao e erro nosso e retentar
 * NAO resolve — por isso ele precisa chegar como recusa, e nao como excecao
 * que a fila tentaria cinco vezes.
 */
const RECUSAS: Record<number, { razao: SendRejectionReason; mensagem: string }> = {
  131047: {
    razao: 'outside_service_window',
    mensagem:
      'Passaram mais de 24 horas desde a última mensagem do cliente. Sem modelo aprovado, o WhatsApp não entrega.',
  },
  131026: {
    razao: 'not_on_whatsapp',
    mensagem: 'Este número não tem WhatsApp.',
  },
  131051: {
    razao: 'unsupported_message',
    mensagem: 'O WhatsApp não aceita este tipo de mensagem.',
  },
  130429: {
    razao: 'rate_limited',
    mensagem: 'Muitas mensagens em pouco tempo. Tente de novo em instantes.',
  },
  131048: {
    razao: 'rate_limited',
    mensagem: 'O WhatsApp limitou o envio para este cliente. Tente de novo mais tarde.',
  },
  131056: {
    razao: 'rate_limited',
    mensagem: 'Muitas mensagens em pouco tempo. Tente de novo em instantes.',
  },
}

type SendRejectionReason = Extract<SendResult, { status: 'rejected' }>['reason']

export function criarRemetenteMeta(opcoes: MetaOptions) {
  const buscar = opcoes.fetch ?? globalThis.fetch

  /**
   * O que ja foi enviado com cada chave de idempotencia.
   *
   * ## O provedor nao ajuda
   *
   * A Meta nao tem chave de idempotencia no POST de mensagem: reenviar o mesmo
   * corpo manda de novo, e o cliente recebe duas vezes — o lojista parecendo
   * insistente com o cliente dele. A porta promete que isso nao acontece,
   * entao a garantia sai daqui.
   *
   * ## O que isto cobre, e o que NAO cobre
   *
   * Cobre a retentativa da fila dentro do mesmo processo, que e o caso que a
   * porta descreve. **Nao cobre** reinicio do worker nem uma segunda
   * instancia: o mapa vive em memoria, e nao ha onde persisti-lo sem o adapter
   * alcancar banco — o que a fronteira proibe.
   *
   * A protecao duravel pertence a quem controla a fila (mesma ideia da caixa
   * de entrada de webhooks). Este mapa e a metade que cabe no adapter, e
   * dize-lo aqui e melhor que anunciar uma garantia maior do que a que existe.
   */
  const enviadas = new Map<string, SendResult>()
  const versao = opcoes.versao ?? VERSAO_DA_META
  const timeoutMs = opcoes.timeoutMs ?? TIMEOUT_PADRAO_MS
  const url = `${opcoes.baseUrl ?? ENDERECO_DA_META}/${versao}/${opcoes.phoneNumberId}/messages`

  async function enviar(
    corpo: Record<string, unknown>,
    toBruto: string,
    idempotencyKey: string,
  ): Promise<SendResult> {
    const jaFoi = enviadas.get(idempotencyKey)
    if (jaFoi !== undefined) return jaFoi

    /*
     * O cadastro guarda DDD + numero; a Meta exige o pais na frente. A
     * diferenca entre os dois e a origem de "a mensagem nao chegou e ninguem
     * sabe" — por isso a normalizacao acontece AQUI, na borda, e nao na
     * esperanca de que quem chama ja tenha feito.
     */
    const to = paraNumeroDaMeta(toBruto)

    const resposta = await buscar(url, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${opcoes.apiToken}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ messaging_product: 'whatsapp', to, ...corpo }),
      /* `AbortSignal.timeout` e nao um setTimeout solto: o segundo deixa a
         requisicao correndo depois de a promessa rejeitar. */
      signal: AbortSignal.timeout(timeoutMs),
    })

    const dados = (await resposta.json().catch(() => ({}))) as Record<string, unknown>

    if (!resposta.ok) return traduzirErro(dados, resposta.status)

    const mensagens = Array.isArray(dados.messages)
      ? (dados.messages as Record<string, unknown>[])
      : []
    const id = String(mensagens[0]?.id ?? '')

    if (id === '') {
      /*
       * 200 sem id nao e sucesso: sem ele nao ha como correlacionar o recibo
       * de entrega depois. Tratar como enviado deixaria a mensagem num limbo
       * — o sistema diria que saiu e nada confirmaria.
       */
      throw new ErroDeIntegracao('A Meta respondeu sem id da mensagem.', {
        provedor: 'meta',
        operacao: 'enviar mensagem',
        status: resposta.status,
        resposta: dados,
      })
    }

    const resultado: SendResult = {
      status: 'sent',
      messageId: id,
      to,
      sentAt: new Date().toISOString(),
    }

    /* So o ENVIO entra no mapa. Recusa nao: "numero invalido" hoje pode ser
       numero corrigido amanha, e guardar a recusa impediria a segunda
       tentativa legitima. */
    enviadas.set(idempotencyKey, resultado)
    return resultado
  }

  /**
   * Lido e digitando no mesmo URL do envio, sem `to`.
   *
   * Nao passa por `enviar`: aquele sempre poe o destinatario e grava o
   * resultado em `enviadas`. Estes sinais podem repetir; uma mensagem de
   * texto repetida nao. Timeout, rede, HTTP ruim ou corpo sem `success`
   * sao engolidos — a resposta em texto segue, e daqui nao sai telefone,
   * corpo da mensagem nem token.
   */
  async function presenca(messageId: string, digitando: boolean): Promise<void> {
    try {
      const resposta = await buscar(url, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${opcoes.apiToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          status: 'read',
          message_id: messageId,
          ...(digitando ? { typing_indicator: { type: 'text' } } : {}),
        }),
        signal: AbortSignal.timeout(timeoutMs),
      })

      const dados = (await resposta.json().catch(() => ({}))) as Record<string, unknown>
      if (!resposta.ok || dados.success !== true) return
    } catch {
      /* Timeout ou rede. O turno de texto nao pode parar por causa disto. */
    }
  }

  return {
    sendText: async (request: SendTextRequest): Promise<SendResult> =>
      enviar(
        {
          type: 'text',
          /* `preview_url: false` de proposito: link de pagamento com previa
             carregaria a pagina do provedor no aparelho do cliente antes de
             ele decidir abrir. */
          text: { body: request.body, preview_url: false },
        },
        request.to,
        request.idempotencyKey,
      ),

    sendMedia: async (request: SendMediaRequest): Promise<SendResult> => {
      const midia =
        request.kind === 'image'
          ? { type: 'image', image: { link: request.url } }
          : {
              type: 'document',
              document: {
                link: request.url,
                ...(request.filename === undefined ? {} : { filename: request.filename }),
              },
            }

      return enviar(midia, request.to, request.idempotencyKey)
    },

    markRead: (messageId: string): Promise<void> => presenca(messageId, false),

    showTyping: (messageId: string): Promise<void> => presenca(messageId, true),

    readInbound: (rawBody: string, signature: string): InboundReadResult => {
      /* Segredo ausente recusa TUDO. Aceitar sem conferir seria transformar
         configuracao faltando em porta aberta — qualquer um postaria uma
         mensagem como se fosse o lojista. */
      if (opcoes.webhookSecret === undefined) return { status: 'invalid_signature' }
      if (!assinaturaConfere(rawBody, signature, opcoes.webhookSecret)) {
        return { status: 'invalid_signature' }
      }

      let corpo: Record<string, unknown>
      try {
        corpo = JSON.parse(rawBody) as Record<string, unknown>
      } catch {
        return { status: 'malformed', reason: 'Corpo do webhook nao e JSON.' }
      }

      return lerMensagens(corpo)
    },
  }
}

/**
 * O erro da Meta no nosso vocabulario.
 *
 * O que nao esta na tabela de recusas LANCA. A distincao e a mesma das outras
 * portas: recusa por DESTINATARIO e resultado — "esse numero nao tem WhatsApp"
 * nao pode desfazer a venda que gerou o comprovante —, e falha de
 * INFRAESTRUTURA e excecao, porque e trabalho para a fila retentar.
 *
 * Traduzir um token invalido em "recusado" faria a fila desistir de uma
 * mensagem que sairia na proxima tentativa; traduzir a janela de 24h em
 * excecao faria ela tentar cinco vezes uma coisa que nunca vai sair.
 */
function traduzirErro(dados: Record<string, unknown>, status: number): SendResult {
  const erro = (dados.error ?? {}) as Record<string, unknown>
  const codigo = Number(erro.code ?? 0)
  const recusa = RECUSAS[codigo]

  if (recusa === undefined) {
    throw new ErroDeIntegracao(
      `A Meta recusou o envio (código ${codigo || '?'}): ${String(erro.message ?? 'sem detalhe')}`,
      { provedor: 'meta', operacao: 'enviar mensagem', status, resposta: dados },
    )
  }

  return { status: 'rejected', reason: recusa.razao, message: recusa.mensagem }
}

/**
 * As mensagens dentro do envelope da Meta.
 *
 * O corpo vem em tres niveis — `entry[].changes[].value.messages[]` —, e a Meta
 * pode juntar avisos em qualquer um deles. Ler so o primeiro perderia os outros
 * com um 200, e ela nao os mandaria de novo — NR-419.
 *
 * Quase tudo que chega ali NAO e mensagem: recibo de entrega, atualizacao de
 * status, evento de outra versao da API. Sem mensagem nenhuma o corpo vira
 * `ignored`, e nao erro: 4xx faria a Meta reentregar para sempre algo que nunca
 * vamos querer. O recibo de falha e a mensagem sem telefone tambem nao viram
 * mensagem, mas saem contados: quem responde 200 a eles precisa registrar.
 */
function lerMensagens(corpo: Record<string, unknown>): InboundReadResult {
  const valores = listaDe(corpo.entry)
    .flatMap((entrada) => listaDe(entrada.changes))
    .map((mudanca) => objetoDe(mudanca.value))
  const failedDeliveries = valores
    .flatMap((valor) => listaDe(valor.statuses))
    .filter((recibo) => recibo.status === 'failed')
    .map(lerFalhaDeEntrega)
  const brutas = valores.flatMap((valor) =>
    listaDe(valor.messages).map((mensagem) => ({
      mensagem,
      to: String(objetoDe(valor.metadata).display_phone_number ?? ''),
    })),
  )
  if (brutas.length === 0) {
    return {
      status: 'ignored',
      reason: 'Aviso sem mensagem — recibo ou status.',
      withoutPhone: 0,
      failedDeliveries,
    }
  }

  const comTelefone = brutas.filter(({ mensagem }) => !veioSemTelefone(mensagem))
  const withoutPhone = brutas.length - comTelefone.length
  if (comTelefone.length === 0) {
    return {
      status: 'ignored',
      reason: 'Mensagem de quem nao mostra o telefone.',
      withoutPhone,
      failedDeliveries,
    }
  }

  const messages = comTelefone.flatMap(({ mensagem, to }) => lerMensagem(mensagem, to) ?? [])
  if (messages.length === 0) {
    return { status: 'malformed', reason: 'Mensagem sem id, remetente ou destino.' }
  }
  return {
    status: 'accepted',
    messages,
    unreadable: comTelefone.length - messages.length,
    withoutPhone,
    failedDeliveries,
  }
}

/**
 * Quem usa nome de usuario no WhatsApp pode chegar so com `from_user_id` —
 * TRI-001. Conferido em 22/12/2026:
 * https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/reference/messages/text
 */
function veioSemTelefone(mensagem: Record<string, unknown>): boolean {
  return String(mensagem.from ?? '') === '' && String(mensagem.from_user_id ?? '') !== ''
}

function lerFalhaDeEntrega(recibo: Record<string, unknown>): FailedDelivery {
  const to = String(recibo.recipient_id ?? '')
  const codigo = Number(listaDe(recibo.errors)[0]?.code ?? NaN)
  return {
    to: to === '' ? null : to,
    reason: RECUSAS[codigo]?.razao ?? null,
    code: Number.isInteger(codigo) ? codigo : null,
  }
}

function lerMensagem(mensagem: Record<string, unknown>, to: string): InboundMessage | undefined {
  const providerMessageId = String(mensagem.id ?? '')
  const from = String(mensagem.from ?? '')
  if (providerMessageId === '' || from === '' || to === '') return undefined

  return {
    providerMessageId,
    from,
    to,
    text: textoDaMensagem(mensagem),
    /*
     * Midia recebida fica de fora deste recorte: a Meta entrega um ID, e
     * baixar o arquivo e outra chamada autenticada, com guarda propria de
     * tamanho e tipo. Anunciar `media` sem baixar daria a `core` uma URL que
     * nao abre.
     */
    media: null,
    /* `timestamp` vem em SEGUNDOS, como string. Tratar como milissegundos
       poria toda conversa em 1970. */
    receivedAt: instanteDaMeta(mensagem.timestamp),
  }
}

/**
 * O que ela escreveu, ou o titulo do que ela tocou — TRI-054.
 *
 * O toque em botao ou item de lista chega sem `text`: vem em `interactive`, e o
 * do botao de um modelo aprovado, em `button`.
 */
function textoDaMensagem(mensagem: Record<string, unknown>): string | null {
  const interativo = objetoDe(mensagem.interactive)
  const candidatos = [
    objetoDe(mensagem.text).body,
    objetoDe(interativo.button_reply).title,
    objetoDe(interativo.list_reply).title,
    objetoDe(mensagem.button).text,
  ]
  return candidatos.find((texto) => typeof texto === 'string') ?? null
}

function objetoDe(valor: unknown): Record<string, unknown> {
  return typeof valor === 'object' && valor !== null ? (valor as Record<string, unknown>) : {}
}

function listaDe(valor: unknown): readonly Record<string, unknown>[] {
  return Array.isArray(valor) ? valor.map(objetoDe) : []
}

/**
 * O numero no formato que a Meta exige.
 *
 * Mesma regra de `whatsappNumberSchema`: 10 ou 11 digitos e DDD + numero sem
 * pais, e o 55 entra na frente. Mais que isso ja vem com pais e passa
 * inteiro — assim um numero que ja chegou certo nao ganha um 55 duplicado.
 */
function paraNumeroDaMeta(bruto: string): string {
  const digitos = bruto.replace(/\D/g, '')
  return digitos.length === 10 || digitos.length === 11 ? `55${digitos}` : digitos
}

function instanteDaMeta(bruto: unknown): string {
  const segundos = Number(bruto ?? NaN)
  return Number.isFinite(segundos)
    ? new Date(segundos * 1000).toISOString()
    : new Date().toISOString()
}

/**
 * HMAC sobre os BYTES que chegaram — RNF-028.
 *
 * A Meta manda `sha256=<hex>` em `X-Hub-Signature-256`, e o prefixo faz parte
 * do cabecalho. Comparacao em tempo constante: `===` vazaria, pelo tempo de
 * resposta, quanto do prefixo bateu.
 *
 * Aqui o HMAC E sobre o corpo — ao contrario do Asaas, que usa token estatico.
 * E por isso que a porta recebe o corpo bruto: reserializar depois de
 * `JSON.parse` muda os bytes e nenhuma assinatura legitima passa.
 */
function assinaturaConfere(rawBody: string, cabecalho: string, segredo: string): boolean {
  const recebida = cabecalho.trim().replace(/^sha256=/, '')
  const esperada = createHmac('sha256', segredo).update(rawBody, 'utf8').digest('hex')

  const a = Buffer.from(recebida, 'utf8')
  const b = Buffer.from(esperada, 'utf8')
  if (a.length !== b.length || a.length === 0) return false
  return timingSafeEqual(a, b)
}

/**
 * O handshake de verificacao do webhook — `GET` com `hub.*`.
 *
 * A Meta chama uma vez, ao cadastrar a URL, e espera o `hub.challenge` de
 * volta EM TEXTO PURO. Devolver JSON faz a verificacao falhar sem dizer por
 * que, e a URL nunca e ativada.
 *
 * Fora do `MessageSender` de proposito: a porta fala de mensagens, e isto e
 * cerimonia de cadastro do provedor.
 */
export function responderVerificacao(
  entrada: { readonly mode: string; readonly token: string; readonly challenge: string },
  verifyToken: string | undefined,
): string | undefined {
  if (verifyToken === undefined) return undefined
  if (entrada.mode !== 'subscribe') return undefined

  const a = Buffer.from(entrada.token, 'utf8')
  const b = Buffer.from(verifyToken, 'utf8')
  if (a.length !== b.length || a.length === 0) return undefined
  return timingSafeEqual(a, b) ? entrada.challenge : undefined
}
