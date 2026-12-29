import {
  confirmDelivery,
  FRASE_PEDIDO_DE_TEXTO,
  processMessage,
  whatsappConversationKey,
  type AgentRuntime,
  type IncomingMessage,
  type PeerDirectory,
} from '@na-regua/agent'
import {
  ErroDeIntegracao,
  type AgentReply,
  type FailedDelivery,
  type InboundMessage,
  type SendResult,
  type SendTextRequest,
} from '@na-regua/contracts'
import type { PendingReplyStore, WebhookInbox } from '@na-regua/core'
import { traced } from '@na-regua/observability/node'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import {
  dividirRespostaWhatsapp,
  formatarTextoWhatsApp,
  responderVerificacao,
  type criarRemetenteMeta,
} from '@na-regua/whatsapp'
import { reportError } from '../plugins/error-reporting.js'
import { recordBuddyReply } from '../plugins/performance.js'

export type WhatsAppWebhookRouteDeps = {
  /**
   * Handshake GET da Meta — basta `WHATSAPP_VERIFY_TOKEN`. Ausente: GET 503.
   */
  readonly verificacao?: {
    readonly verifyToken: string
  }
  /**
   * POST inbound — exige `WHATSAPP_PROVIDER=meta`, token de envio, phone id e
   * App Secret (`WHATSAPP_WEBHOOK_SECRET`). Ausente: POST 503 ou 401 se só o
   * verify token estiver configurado.
   */
  readonly meta?:
    | {
        readonly remetente: ReturnType<typeof criarRemetenteMeta>
        readonly peers: PeerDirectory
        readonly inbox: WebhookInbox
        /** Para a resposta que nao saiu sobreviver ao reinicio. Ausente: so em memoria. */
        readonly pendingReplies?: PendingReplyStore
        /** Ausente quando o assistente nao montou; texto vazio ainda recebe frase fixa. */
        readonly runtime?: AgentRuntime
        /**
         * Permite substituir em teste. Produção usa `processMessage` no runtime
         * com `peers` do webhook.
         */
        readonly executarTurno?: (
          runtime: AgentRuntime,
          input: IncomingMessage,
        ) => Promise<AgentReply>
      }
    | undefined
  /**
   * Pausa da rajada, intervalo entre balões e renovação do digitando.
   * Ausente: `setTimeout`. Teste injeta um relógio para não dormir.
   */
  readonly scheduler?: {
    esperar(ms: number): Promise<void>
  }
  /**
   * Relógio de “agora”: diz se o carimbo da Meta está atrasado e data o envio.
   * Ausente: `new Date()`. Teste injeta o instante do cenário.
   */
  readonly agora?: () => Date
}

const INDISPONIVEL = { error: { code: 'UNAVAILABLE' as const } }
const PROVEDOR = 'meta'
const ROTA_DO_WEBHOOK = '/webhooks/whatsapp'
const CABECALHO_ASSINATURA = 'x-hub-signature-256'

/** Mensagem fixa quando a dona manda mídia ou corpo vazio — sem modelo (RNF-073). */
export const FRASE_PEDIDO_DE_TEXTO_WHATSAPP = FRASE_PEDIDO_DE_TEXTO

const FRASE_DE_FALHA_WHATSAPP = 'Não consegui responder agora. Tente de novo em instantes.'

/**
 * Vai no lugar de uma proposta que ela nao recebeu e que ja nao vale, e tambem
 * quando a mensagem dela chegou tarde demais para o assistente ler.
 */
export const FRASE_DE_PEDIDO_PERDIDO =
  'Fiquei sem conexão e um pedido seu ficou sem resposta. Se ainda precisar, mande de novo.'

const RESPOSTAS_VISIVEIS = new Set<AgentReply['kind']>([
  'answer',
  'clarify',
  'unknown',
  'confirmation',
])

/** Depois do último texto com conteúdo, antes de chamar o assistente. */
const PAUSA_DA_RAJADA_MS = 3_000
/** Digitando e espera entre um balão e o seguinte. O primeiro não espera. */
const INTERVALO_ENTRE_BALOES_MS = 800
/** O provedor apaga o digitando em 25 s; renovamos se a resposta ainda não saiu. */
const RENOVACAO_DIGITANDO_MS = 20_000
/**
 * Reentrega da Meta conserva o `timestamp` original. Acima disto a dona já
 * seguiu a conversa — responder ao pedido agora parece mensagem espontânea, e
 * gravaria uma venda que ela pode ter lançado de outro jeito.
 * Entrega ao vivo chegou em ~6 s; as de “Oi” reentregues tinham 22–100 min.
 */
const ATRASO_MAXIMO_MS = 3 * 60_000

/** Na volta de uma queda chegam todas juntas, e um aviso por conversa basta. */
const INTERVALO_DO_AVISO_DE_ATRASO_MS = 10 * 60_000

/** Depois disto a janela da Meta fechou, e a resposta seria recusada. */
const VALIDADE_DA_RESPOSTA_MS = 24 * 60 * 60_000

/** O limite e do numero, que e um so: numa rajada, toda loja bateria nele. */
const INTERVALO_DO_AVISO_DE_LIMITE_MS = 10 * 60_000

type MetaPronta = NonNullable<WhatsAppWebhookRouteDeps['meta']>

type Fragmento = {
  readonly id: string
  readonly texto: string
  readonly receivedAt: string
  readonly companyId: string
  readonly from: string
  readonly requestId: string
  readonly now: Date
  /** Quando ela escreveu; ausente = o carimbo nao e de confianca. */
  readonly sentAt: Date | undefined
}

type Sequencia = {
  readonly fragmentos: Fragmento[]
  geracao: number
  iniciada: boolean
  /** O prazo venceu enquanto outro turno da mesma conversa ainda respondia. */
  vencida: boolean
  readonly conclusao: Promise<void>
  concluir: () => void
  rejeitar: (erro: unknown) => void
}

/** A mensagem entrou na fila da conversa; `conclusao` resolve com a resposta. */
type Recebimento = { readonly conclusao: Promise<void> }

const CONCLUIDO: Recebimento = { conclusao: Promise.resolve() }

/** O que falta mandar para a lojista. */
type Resposta = {
  readonly conversa: string
  /** As mensagens dela que esta resposta atende. */
  readonly ids: readonly [string, ...string[]]
  readonly companyId: string
  readonly to: string
  readonly inboundAt: string
  readonly requestId: string
  readonly prontaEm: number
  /** A hora do turno que a escreveu. Ausente: frase fixa, que nao esta na conversa. */
  readonly turnAt?: Date | undefined
  /** A proposta que o texto mostra: o "pode" dela so vale depois da entrega. */
  readonly confirmationId?: string | undefined
  /** A conversa seguiu antes de a proposta chegar: este texto nao vale mais. */
  isAposentada: boolean
  /** A Meta recusou um balao: ela nao leu a resposta inteira. */
  hasRecusa: boolean
  partes: readonly string[]
  enviadas: number
  entrega: Promise<void> | undefined
}

type EstadoDaConversa = {
  espera: Sequencia | null
  curso: Sequencia | null
}

/**
 * Webhook do WhatsApp — NR-046, RNF-028.
 *
 * Mesmo desenho do Asaas: escopo com parser de corpo em string, sem sessao.
 * O HMAC da Meta e sobre os bytes que chegaram; reserializar depois de
 * `JSON.parse` muda a assinatura e nenhum POST legitimo passa.
 */
export function registerWhatsAppWebhookRoutes(
  app: FastifyInstance,
  deps: WhatsAppWebhookRouteDeps,
): void {
  const scheduler = deps.scheduler ?? {
    esperar: (ms: number) =>
      new Promise<void>((resolve) => {
        setTimeout(() => resolve(), ms)
      }),
  }

  const relogio = deps.agora ?? (() => new Date())

  /*
   * A rajada vive neste processo, como o mapa de idempotencia do envio.
   * Duas instancias nao juntam textos uma da outra.
   */
  const porChave = new Map<string, EstadoDaConversa>()
  /** Por id de mensagem, enquanto ela esta em andamento. */
  const recebimentos = new Map<string, Promise<Recebimento>>()
  /**
   * Por id de mensagem, a resposta que nao saiu porque a Meta caiu — NR-419.
   *
   * O turno ja aconteceu e pode ter gravado. Refaze-lo na reentrega leria o
   * "pode" outra vez, e ele aceitaria a proposta que estiver aberta agora. Se a api
   * reiniciar no meio, `recuperar` a traz de volta pelo banco (NR-442).
   *
   * Entregue, ela continua aqui ate vencer: outra mensagem da mesma rajada pode
   * ter lido a caixa como pendente um instante antes, e refaria o turno.
   */
  const respostasGuardadas = new Map<string, Resposta>()
  let limiteAvisadoEm = Number.NEGATIVE_INFINITY
  /** Por conversa, quando ela soube que uma mensagem se perdeu — TRI-005. */
  const atrasosAvisados = new Map<string, number>()

  void app.register(
    async (escopo) => {
      escopo.addContentTypeParser(
        'application/json',
        { parseAs: 'string' },
        (_request, body, done) => {
          done(null, body)
        },
      )

      escopo.get('/whatsapp', async (request, reply) => {
        const verifyToken = deps.verificacao?.verifyToken
        if (verifyToken === undefined) {
          return reply.code(503).send(INDISPONIVEL)
        }

        const consulta = request.query as Record<string, string | undefined>
        const challenge = responderVerificacao(
          {
            mode: consulta['hub.mode'] ?? '',
            token: consulta['hub.verify_token'] ?? '',
            challenge: consulta['hub.challenge'] ?? '',
          },
          verifyToken,
        )

        if (challenge === undefined) {
          return reply.code(403).send()
        }

        return reply.type('text/plain').code(200).send(challenge)
      })

      escopo.post('/whatsapp', async (request, reply) => {
        const meta = deps.meta
        if (meta === undefined) {
          if (deps.verificacao !== undefined) {
            return reply
              .code(401)
              .send({ error: { code: 'UNAUTHORIZED', message: 'Nao autorizado.' } })
          }
          return reply.code(503).send(INDISPONIVEL)
        }

        const corpoBruto = typeof request.body === 'string' ? request.body : ''
        const assinatura = cabecalhoAssinatura(request)
        const leitura = meta.remetente.readInbound(corpoBruto, assinatura)

        if (leitura.status === 'invalid_signature') {
          return reply
            .code(401)
            .send({ error: { code: 'UNAUTHORIZED', message: 'Nao autorizado.' } })
        }
        if (leitura.status === 'malformed') {
          return reply.code(400).send({ error: { code: 'BAD_REQUEST', message: leitura.reason } })
        }

        if (leitura.withoutPhone > 0) {
          /* O vinculo da loja e pelo telefone. Sem ele nao ha a quem responder,
             e o 200 e para a Meta nao insistir. */
          request.log.warn(
            { requestId: request.id, withoutPhone: leitura.withoutPhone },
            'mensagem do WhatsApp sem o telefone de quem escreveu',
          )
        }
        await registrarFalhasDeEntrega(meta, leitura.failedDeliveries, request.id)
        if (leitura.status === 'ignored') {
          return reply.code(200).send()
        }

        if (leitura.unreadable > 0) {
          /* 200 mesmo assim: reentregar nao tornaria a mensagem legivel. */
          request.log.error(
            { requestId: request.id, unreadable: leitura.unreadable },
            'whatsapp webhook mensagem ilegivel na entrega',
          )
        }

        await receberEntrega(meta, leitura.messages, request)
        return reply.code(200).send()
      })
    },
    { prefix: '/webhooks' },
  )

  /**
   * A Meta junta varias mensagens em uma entrega, e a resposta e uma so. Todas
   * seguem ate o fim mesmo quando uma falha; ai o erro faz a Meta reentregar, e a
   * caixa de entrada segura as que ja deram certo — NR-419.
   */
  async function receberEntrega(
    meta: MetaPronta,
    mensagens: readonly InboundMessage[],
    request: FastifyRequest,
  ): Promise<void> {
    const conclusoes: Promise<void>[] = []
    const falhas: unknown[] = []
    for (const mensagem of mensagens) {
      /* Uma por vez: e a ordem de chegada que monta o texto da rajada. */
      try {
        const { conclusao } = await receber(meta, mensagem, request)
        conclusoes.push(conclusao)
      } catch (erro) {
        falhas.push(erro)
      }
    }

    for (const resultado of await Promise.allSettled(conclusoes)) {
      if (resultado.status === 'rejected') falhas.push(resultado.reason)
    }
    if (falhas.length > 0) throw falhas[0]
  }

  /** A mesma mensagem, de novo e ao mesmo tempo, espera a que ja esta em andamento. */
  function receber(
    meta: MetaPronta,
    inbound: InboundMessage,
    request: FastifyRequest,
  ): Promise<Recebimento> {
    const id = inbound.providerMessageId
    const emAndamento = recebimentos.get(id)
    if (emAndamento !== undefined) return emAndamento

    const recebimento = admitir(meta, inbound, request)
    recebimentos.set(id, recebimento)
    const esquecer = () => recebimentos.delete(id)
    void recebimento.then(({ conclusao }) => conclusao).then(esquecer, esquecer)
    return recebimento
  }

  async function admitir(
    meta: MetaPronta,
    inbound: InboundMessage,
    request: FastifyRequest,
  ): Promise<Recebimento> {
    const vinculo = await meta.peers.resolve(inbound.from)
    if (vinculo === null) {
      /* Número sem vínculo, inativo ou não-dona: não grava, não chama o
         assistente, não envia (data-model NR-046). */
      return CONCLUIDO
    }

    const chegouEm = relogio()
    const texto = inbound.text?.trim() ?? ''
    const kind = texto === '' ? 'empty' : 'text'
    const agora = new Date()
    const requestId = request.id

    const situacao = await meta.inbox.registrar({
      provider: PROVEDOR,
      eventId: inbound.providerMessageId,
      companyId: vinculo.companyId,
      payload: { kind, id: inbound.providerMessageId },
      receivedAt: agora,
    })
    if (situacao === 'processado') return CONCLUIDO

    /* Antes do limite de atraso: ela mandou na hora, quem demorou fomos nos. */
    const guardada =
      respostasGuardadas.get(inbound.providerMessageId) ??
      (situacao === 'pendente'
        ? await recuperar(meta, vinculo.companyId, inbound, requestId)
        : undefined)
    if (guardada !== undefined) {
      await responder(meta, guardada)
      return CONCLUIDO
    }

    const enviadaEm = Date.parse(inbound.receivedAt)
    const idadeMs = Number.isFinite(enviadaEm) ? relogio().getTime() - enviadaEm : 0
    if (idadeMs > ATRASO_MAXIMO_MS) {
      await avisarAtraso(meta, vinculo.companyId, inbound, { requestId, idadeMs })
      return CONCLUIDO
    }

    request.log.info(
      { requestId, companyId: vinculo.companyId, userId: vinculo.userId },
      'whatsapp webhook turno',
    )

    /* Sem esperar: com a Meta lenta, o lido seguraria as outras mensagens da
       mesma entrega. */
    void chamarPresenca(() => meta.remetente.markRead(inbound.providerMessageId))

    if (texto === '') {
      /* Foto, áudio ou só espaços: frase fixa já, sem entrar na pausa e
         sem reiniciar a rajada que já esteja esperando. */
      await chamarPresenca(() => meta.remetente.showTyping(inbound.providerMessageId))
      await responder(
        meta,
        criarResposta({
          conversa: whatsappConversationKey(vinculo.companyId, inbound.from),
          ids: [inbound.providerMessageId],
          companyId: vinculo.companyId,
          to: inbound.from,
          inboundAt: inbound.receivedAt,
          requestId,
          partes: [FRASE_PEDIDO_DE_TEXTO_WHATSAPP],
        }),
      )
      return CONCLUIDO
    }

    const { conclusao } = entrarNaSequencia({
      id: inbound.providerMessageId,
      texto,
      receivedAt: inbound.receivedAt,
      companyId: vinculo.companyId,
      from: inbound.from,
      requestId,
      now: agora,
      sentAt: horaDeEnvio(enviadaEm, chegouEm, { requestId, companyId: vinculo.companyId }),
    })
    return { conclusao }
  }

  /**
   * O pedido se perdeu, e ela acha que o Buddy leu — TRI-005. Diz uma vez por
   * conversa; depois de 24 horas a Meta recusaria o aviso, e fica so o log.
   */
  async function avisarAtraso(
    meta: MetaPronta,
    companyId: string,
    inbound: InboundMessage,
    { requestId, idadeMs }: { readonly requestId: string; readonly idadeMs: number },
  ): Promise<void> {
    const atrasoMin = Math.round(idadeMs / 60_000)
    app.log.warn({ requestId, companyId, atrasoMin }, 'mensagem do WhatsApp chegou tarde demais')

    const conversa = whatsappConversationKey(companyId, inbound.from)
    const agora = relogio().getTime()
    for (const [chave, avisadoEm] of atrasosAvisados) {
      if (agora - avisadoEm >= INTERVALO_DO_AVISO_DE_ATRASO_MS) atrasosAvisados.delete(chave)
    }
    if (atrasosAvisados.has(conversa) || idadeMs > VALIDADE_DA_RESPOSTA_MS) {
      await marcarProcessado(meta, companyId, [inbound.providerMessageId])
      return
    }
    atrasosAvisados.set(conversa, agora)
    await responder(
      meta,
      criarResposta({
        conversa,
        ids: [inbound.providerMessageId],
        companyId,
        to: inbound.from,
        inboundAt: inbound.receivedAt,
        requestId,
        partes: [FRASE_DE_PEDIDO_PERDIDO],
      }),
    )
  }

  /**
   * O carimbo da Meta, que decide se ela respondeu depois de ler a proposta.
   *
   * Adiante da nossa chegada, um dos dois relogios esta errado e a comparacao
   * com a hora da entrega nao diz nada — NR-427.
   */
  function horaDeEnvio(
    enviadaEm: number,
    chegouEm: Date,
    ids: { readonly requestId: string; readonly companyId: string },
  ): Date | undefined {
    if (enviadaEm <= chegouEm.getTime()) return new Date(enviadaEm)
    app.log.warn(ids, 'hora da mensagem do WhatsApp nao e de confianca')
    return undefined
  }

  function entrarNaSequencia(fragmento: Fragmento): Sequencia {
    const chave = whatsappConversationKey(fragmento.companyId, fragmento.from)
    const estado = estadoDa(chave)
    if (estado.espera === null) {
      estado.espera = criarSequencia()
    }

    const sequencia = estado.espera
    sequencia.fragmentos.push(fragmento)
    armarPrazo(chave, sequencia)
    return sequencia
  }

  function estadoDa(chave: string): EstadoDaConversa {
    const existente = porChave.get(chave)
    if (existente !== undefined) return existente
    const criado: EstadoDaConversa = { espera: null, curso: null }
    porChave.set(chave, criado)
    return criado
  }

  function armarPrazo(chave: string, sequencia: Sequencia): void {
    sequencia.geracao += 1
    sequencia.vencida = false
    const geracao = sequencia.geracao
    void scheduler.esperar(PAUSA_DA_RAJADA_MS).then(() => {
      vencerPrazo(chave, sequencia, geracao)
    })
  }

  function vencerPrazo(chave: string, sequencia: Sequencia, geracao: number): void {
    if (sequencia.geracao !== geracao) return
    const estado = porChave.get(chave)
    if (estado === undefined || estado.espera !== sequencia) return
    if (estado.curso !== null) {
      sequencia.vencida = true
      return
    }
    disparar(chave, sequencia)
  }

  function disparar(chave: string, sequencia: Sequencia): void {
    const estado = porChave.get(chave)
    if (estado === undefined) return
    if (sequencia.iniciada || estado.curso !== null || estado.espera !== sequencia) return

    sequencia.iniciada = true
    estado.espera = null
    estado.curso = sequencia
    void concluirTurno(chave, estado, sequencia)
  }

  async function concluirTurno(
    chave: string,
    estado: EstadoDaConversa,
    sequencia: Sequencia,
  ): Promise<void> {
    try {
      await executarTurno(chave, sequencia)
      sequencia.concluir()
    } catch (erro) {
      sequencia.rejeitar(erro)
    } finally {
      if (estado.curso === sequencia) estado.curso = null

      const proxima = estado.espera
      if (proxima !== null && proxima.vencida) disparar(chave, proxima)

      if (estado.curso === null && estado.espera === null) porChave.delete(chave)
    }
  }

  async function executarTurno(chave: string, sequencia: Sequencia): Promise<void> {
    const meta = deps.meta
    if (meta === undefined) return

    const fragmentos = naOrdemEmQueElaEscreveu(sequencia.fragmentos)
    const primeiro = fragmentos[0]
    const ultimo = fragmentos[fragmentos.length - 1]
    if (primeiro === undefined || ultimo === undefined) return

    const turno = meta.executarTurno ?? traced(processMessage)
    const texto = fragmentos.map((fragmento) => fragmento.texto).join('\n')
    const sentAt = primeiraHoraDeEnvio(fragmentos)
    const montar = (
      partes: readonly string[],
      doTurno: Pick<Resposta, 'confirmationId' | 'turnAt'> = {},
    ) =>
      criarResposta({
        conversa: chave,
        ids: [primeiro.id, ...fragmentos.slice(1).map((fragmento) => fragmento.id)],
        companyId: primeiro.companyId,
        to: primeiro.from,
        inboundAt: primeiro.receivedAt,
        requestId: primeiro.requestId,
        partes,
        ...doTurno,
      })
    let resposta = montar([])
    let respondida: AgentReply['kind'] = 'ignored'

    aposentarPropostas(chave)

    if (meta.runtime !== undefined) {
      await chamarPresenca(() => meta.remetente.showTyping(ultimo.id))
      try {
        const { kind, text, confirmationId } = await renovarDigitando(
          meta,
          ultimo.id,
          turno(meta.runtime, {
            text: texto,
            requestId: primeiro.requestId,
            now: primeiro.now,
            channel: 'whatsapp',
            peer: primeiro.from,
            ...(sentAt === undefined ? {} : { sentAt }),
          }),
        )
        if (RESPOSTAS_VISIVEIS.has(kind) && text.trim() !== '') {
          resposta = montar(emBaloes(text), { confirmationId, turnAt: primeiro.now })
          silenciarReapresentada(resposta)
          respondida = kind
        }
      } catch (erro) {
        /* Ela recebe um pedido de desculpas, e a falha precisa aparecer para
           nos. So o tipo no log: o erro do modelo carrega a conversa junto. */
        const { requestId, companyId } = primeiro
        const tipo = erro instanceof Error ? erro.constructor.name : typeof erro
        app.log.error({ requestId, companyId, tipo }, 'turno do assistente no WhatsApp falhou')
        reportError(app, erro, { route: ROTA_DO_WEBHOOK, method: 'POST', requestId, companyId })
        resposta = montar([FRASE_DE_FALHA_WHATSAPP])
      }
    }

    await responder(meta, resposta)
    /* Da ultima mensagem dela ate a nossa sair, que e como a RNF-006 mede. */
    recordBuddyReply(respondida, Date.now() - ultimo.now.getTime())
  }

  function criarResposta(
    dados: Omit<Resposta, 'prontaEm' | 'isAposentada' | 'hasRecusa' | 'enviadas' | 'entrega'>,
  ): Resposta {
    return {
      ...dados,
      isAposentada: false,
      hasRecusa: false,
      partes: dados.partes.filter((parte) => parte.trim() !== ''),
      prontaEm: relogio().getTime(),
      enviadas: 0,
      entrega: undefined,
    }
  }

  /**
   * A conversa seguiu: a proposta que ela nao chegou a ler foi trocada ou
   * recusada pelo turno novo. Entregue agora, ela responderia "pode" a uma e
   * aceitaria a outra.
   */
  function aposentarPropostas(conversa: string): void {
    for (const resposta of respostasGuardadas.values()) {
      if (resposta.conversa !== conversa || resposta.confirmationId === undefined) continue
      aposentar(resposta)
    }
  }

  function aposentar(resposta: Resposta): void {
    if (resposta.isAposentada) return
    resposta.isAposentada = true
    if (resposta.enviadas === resposta.partes.length) return
    resposta.partes = [...resposta.partes.slice(0, resposta.enviadas), FRASE_DE_PEDIDO_PERDIDO]
  }

  /** A mesma proposta foi mostrada de novo: "mande de novo" criaria outra igual. */
  function silenciarReapresentada({ conversa, confirmationId }: Resposta): void {
    if (confirmationId === undefined) return
    for (const antiga of respostasGuardadas.values()) {
      if (antiga.conversa !== conversa || antiga.confirmationId !== confirmationId) continue
      antiga.partes = antiga.partes.slice(0, antiga.enviadas)
    }
  }

  /** Uma entrega por vez: a rajada tem varios ids, e a Meta reentrega cada um. */
  function responder(meta: MetaPronta, resposta: Resposta): Promise<void> {
    resposta.entrega ??= entregar(meta, resposta).finally(() => {
      resposta.entrega = undefined
    })
    return resposta.entrega
  }

  async function entregar(meta: MetaPronta, resposta: Resposta): Promise<void> {
    try {
      await enviarPartes(meta, resposta)
      await avisarEntrega(meta, resposta)
      await marcarProcessado(meta, resposta.companyId, resposta.ids)
    } catch (erro) {
      guardar(resposta)
      await guardarNoBanco(meta, resposta)
      throw erro
    }
  }

  /** Uma falha aqui so tira a protecao contra o reinicio: a memoria ja a guardou. */
  async function guardarNoBanco(meta: MetaPronta, resposta: Resposta): Promise<void> {
    const { companyId, requestId, turnAt } = resposta
    if (meta.pendingReplies === undefined || turnAt === undefined) return
    try {
      await meta.pendingReplies.save(companyId, {
        messageIds: resposta.ids,
        conversationKey: resposta.conversa,
        turnAt,
        confirmationId: resposta.confirmationId,
        sentParts: resposta.enviadas,
      })
    } catch (erro) {
      const tipo = erro instanceof Error ? erro.constructor.name : typeof erro
      app.log.error({ requestId, companyId, tipo }, 'resposta pendente so ficou na memoria')
    }
  }

  /**
   * A resposta que nao saiu antes de a api reiniciar — NR-442, TRI-006.
   *
   * O que aconteceu com ela enquanto isso vem do banco: a proposta de uma conversa que
   * seguiu nao e mais oferecida, e a que ja foi mostrada de novo nao se repete.
   */
  async function recuperar(
    meta: MetaPronta,
    companyId: string,
    inbound: InboundMessage,
    requestId: string,
  ): Promise<Resposta | undefined> {
    const encontrada = await meta.pendingReplies?.find(companyId, inbound.providerMessageId)
    if (encontrada === undefined) return undefined
    const { confirmationId, turnAt } = encontrada
    const [primeiro = inbound.providerMessageId, ...demais] = encontrada.messageIds
    const conversa = whatsappConversationKey(companyId, inbound.from)

    /* Daqui ate guardar nao ha espera: as mensagens da mesma rajada voltam juntas,
       e a segunda precisa encontrar a resposta da primeira. */
    for (const id of encontrada.messageIds) {
      const outra = respostasGuardadas.get(id)
      if (outra !== undefined) return outra
    }
    const resposta = criarResposta({
      conversa,
      ids: [primeiro, ...demais],
      companyId,
      to: inbound.from,
      inboundAt: inbound.receivedAt,
      requestId,
      partes: emBaloes(encontrada.text),
      confirmationId,
      turnAt,
    })
    resposta.enviadas = Math.min(encontrada.sentParts, resposta.partes.length)
    const isConversaEmCurso = (porChave.get(conversa)?.curso ?? null) !== null
    if (confirmationId !== undefined && (encontrada.isSuperseded || isConversaEmCurso)) {
      if (encontrada.wasProposalShown) resposta.partes = resposta.partes.slice(0, resposta.enviadas)
      aposentar(resposta)
    }
    guardar(resposta)
    return resposta
  }

  /** Antes do turno seguinte, que so aceita proposta entregue. */
  async function avisarEntrega(meta: MetaPronta, resposta: Resposta): Promise<void> {
    const { companyId, confirmationId, hasRecusa, isAposentada } = resposta
    if (meta.runtime === undefined || confirmationId === undefined) return
    if (hasRecusa || isAposentada) return
    await confirmDelivery(meta.runtime, companyId, { confirmationId }, relogio())
  }

  async function enviarPartes(meta: MetaPronta, resposta: Resposta): Promise<void> {
    const [primeiraMensagem] = resposta.ids
    const ultimaMensagem = resposta.ids.at(-1) ?? primeiraMensagem
    while (resposta.enviadas < resposta.partes.length) {
      if (resposta.enviadas > 0) {
        await chamarPresenca(() => meta.remetente.showTyping(ultimaMensagem))
        await scheduler.esperar(INTERVALO_ENTRE_BALOES_MS)
      }
      const resultado = await enviarTexto(meta, {
        requestId: resposta.requestId,
        companyId: resposta.companyId,
        to: resposta.to,
        body: resposta.partes[resposta.enviadas] ?? '',
        inboundAt: resposta.inboundAt,
        idempotencyKey: `${primeiraMensagem}:${resposta.enviadas + 1}`,
        requestedAt: relogio().toISOString(),
      })
      if (resultado.status === 'rejected') {
        /* O resto sairia sem o comeco, ou seria recusado pelo mesmo motivo. */
        resposta.hasRecusa = true
        resposta.enviadas = resposta.partes.length
        return
      }
      resposta.enviadas += 1
    }
  }

  function guardar(resposta: Resposta): void {
    const limite = relogio().getTime() - VALIDADE_DA_RESPOSTA_MS
    for (const [id, { prontaEm }] of respostasGuardadas) {
      if (prontaEm < limite) respostasGuardadas.delete(id)
    }
    for (const id of resposta.ids) respostasGuardadas.set(id, resposta)
  }

  async function enviarTexto(
    meta: MetaPronta,
    pedido: {
      requestId: string
      companyId: string
      to: string
      body: string
      inboundAt: string
      idempotencyKey: string
      requestedAt: string
    },
  ): Promise<SendResult> {
    const mensagem: SendTextRequest = {
      companyId: pedido.companyId,
      to: pedido.to,
      body: pedido.body,
      consent: { basis: 'service_reply', inboundAt: pedido.inboundAt },
      idempotencyKey: pedido.idempotencyKey,
      requestedAt: pedido.requestedAt,
    }
    const resultado = await meta.remetente.sendText(mensagem)
    if (resultado.status === 'rejected') registrarRecusa(pedido, resultado.reason)
    return resultado
  }

  /**
   * A Meta aceitou o envio e so depois disse que nao entregou — TRI-004.
   *
   * Vai para o mesmo log da recusa imediata. A mensagem nao sai de novo: o
   * motivo que a barrou continua valendo.
   */
  async function registrarFalhasDeEntrega(
    meta: MetaPronta,
    falhas: readonly FailedDelivery[],
    requestId: string,
  ): Promise<void> {
    for (const { to, reason, code } of falhas) {
      const vinculo = to === null ? null : await meta.peers.resolve(to)
      registrarRecusa({ requestId, companyId: vinculo?.companyId }, reason, code)
    }
  }

  /**
   * A lojista ficou sem resposta, e so nos sabemos — NR-419.
   *
   * Recusa pelo destinatario e resultado esperado e fica no log. Limite de envio
   * cala todas as lojas de uma vez, e por isso tambem vai ao Sentry.
   */
  function registrarRecusa(
    {
      requestId,
      companyId,
    }: { readonly requestId: string; readonly companyId?: string | undefined },
    reason: FailedDelivery['reason'],
    code?: FailedDelivery['code'],
  ): void {
    app.log.warn({ requestId, companyId, reason, code }, 'resposta recusada pelo WhatsApp')
    if (reason !== 'rate_limited') return

    const agora = Date.now()
    if (agora - limiteAvisadoEm < INTERVALO_DO_AVISO_DE_LIMITE_MS) return
    limiteAvisadoEm = agora
    const erro = new ErroDeIntegracao('O WhatsApp limitou o envio.', {
      provedor: PROVEDOR,
      operacao: 'enviar mensagem',
      status: 429,
    })
    reportError(app, erro, { route: ROTA_DO_WEBHOOK, method: 'POST', requestId, companyId })
  }

  async function renovarDigitando<T>(
    meta: MetaPronta,
    messageId: string,
    trabalho: Promise<T>,
  ): Promise<T> {
    let terminou = false
    const encerrado = trabalho.then(
      (valor) => {
        terminou = true
        return { ok: true as const, valor }
      },
      (erro: unknown) => {
        terminou = true
        return { ok: false as const, erro }
      },
    )

    while (!terminou) {
      const sinal = await Promise.race([
        encerrado.then(() => 'pronto' as const),
        scheduler.esperar(RENOVACAO_DIGITANDO_MS).then(() => 'espera' as const),
      ])
      if (terminou || sinal === 'pronto') break
      await chamarPresenca(() => meta.remetente.showTyping(messageId))
    }

    const resultado = await encerrado
    if (!resultado.ok) throw resultado.erro
    return resultado.valor
  }
}

/**
 * A Meta nao garante a ordem de entrega — TRI-003. O carimbo dela e em segundos,
 * entao no mesmo segundo vale a de chegada, que `sort` conserva.
 */
function naOrdemEmQueElaEscreveu(fragmentos: readonly Fragmento[]): readonly Fragmento[] {
  return [...fragmentos].sort((a, b) => Date.parse(a.receivedAt) - Date.parse(b.receivedAt))
}

/** Numa rajada, uma parte escrita antes da entrega basta para o aceite nao valer. */
function primeiraHoraDeEnvio(fragmentos: readonly Fragmento[]): Date | undefined {
  const horas: number[] = []
  for (const { sentAt } of fragmentos) {
    if (sentAt === undefined) return undefined
    horas.push(sentAt.getTime())
  }
  return new Date(Math.min(...horas))
}

function criarSequencia(): Sequencia {
  let resolver: () => void = () => undefined
  let rejeitarPromise: (erro: unknown) => void = () => undefined
  let encerrada = false
  const conclusao = new Promise<void>((resolve, reject) => {
    resolver = resolve
    rejeitarPromise = reject
  })
  /*
   * O prazo pode rejeitar esta promessa no mesmo instante em que o handler
   * ainda está entrando no await. O catch evita rejeição sem ouvinte; quem
   * espera a sequência continua vendo o erro.
   */
  void conclusao.catch((erro: unknown) => {
    void erro
  })

  return {
    fragmentos: [],
    geracao: 0,
    iniciada: false,
    vencida: false,
    conclusao,
    concluir: () => {
      if (encerrada) return
      encerrada = true
      resolver()
    },
    rejeitar: (erro: unknown) => {
      if (encerrada) return
      encerrada = true
      rejeitarPromise(erro)
    },
  }
}

const emBaloes = (texto: string) => dividirRespostaWhatsapp(formatarTextoWhatsApp(texto))

async function chamarPresenca(acao: () => Promise<void>): Promise<void> {
  try {
    await acao()
  } catch (erro) {
    /* Lido e digitando não podem segurar a resposta nem o turno seguinte. */
    void erro
  }
}

async function marcarProcessado(
  meta: MetaPronta,
  companyId: string,
  ids: readonly string[],
): Promise<void> {
  const processedAt = new Date()
  for (const eventId of ids) {
    await meta.inbox.marcarProcessado({
      provider: PROVEDOR,
      eventId,
      companyId,
      processedAt,
    })
  }
}

function cabecalhoAssinatura(request: FastifyRequest): string {
  const bruto = request.headers[CABECALHO_ASSINATURA]
  return typeof bruto === 'string' ? bruto : ''
}
