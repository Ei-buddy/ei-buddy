import { z } from 'zod'
import { baseEnvSchema, opcionalNaoVazia, providerSchema } from './base.js'
import { diasOuZeroOpcional, emailEnvShape, numeroPositivoOpcional, webUrlSchema } from './email.js'
import { observabilityEnvShape, usageEventsEnvShape } from './observability.js'
import { parseEnv } from './parse.js'
import {
  PROVIDER_FAULTS_REFUSAL,
  providerFaultsAllowed,
  providerFaultsEnvShape,
} from './provider-faults.js'

/** Caminho default relativo a raiz do repo. Ausente/vazio no .env cai aqui. */
export const DEFAULT_AGENT_STUDIO_PRESETS = 'packages/agent/studio/presets.json'

/** O modelo do Buddy sem `AGENT_MODEL`. Os evals leem daqui, para avaliar o mesmo — NR-417. */
export const DEFAULT_AGENT_MODEL = 'openai/gpt-6-luna'

/**
 * O endereco PUBLICO da api para um provedor avisar — so HTTPS, porque o aviso
 * leva um segredo no cabecalho, e sem a barra do fim.
 */
const enderecoPublico = (nome: string) =>
  opcionalNaoVazia.pipe(
    z
      .string()
      .url(`${nome} precisa ser uma URL, ex.: https://api.eibuddy.com.br`)
      .refine((v) => v.startsWith('https://'), `${nome} precisa ser https://.`)
      .transform((v) => v.replace(/\/+$/, ''))
      .optional(),
  )

/**
 * Variaveis que `apps/api` precisa para subir — ambientes.md#matriz.
 *
 * So entram aqui variaveis que o processo realmente le hoje, mais as
 * marcadas Obr. na matriz que ja tem consumidor no codigo (AUTH_PROVIDER e
 * JWT_SECRET, por DEC-008). As de PagMaxx, fiscal e Open Finance ficam de
 * fora ate os adapters existirem — colocar aqui uma lista de campos
 * obrigatorios que nada consome ainda so far barrar o boot local sem
 * necessidade.
 */
/** O endereco oficial da API da Meta — o unico aceito em producao. */
const META_API_URL = 'https://graph.facebook.com'

/** Dias inteiros e positivos, ou ausente — o mesmo formato. */
const diasOpcionais = numeroPositivoOpcional

const apiEnvFields = baseEnvSchema.extend({
  API_PORT: z.coerce
    .number({ error: 'API_PORT precisa ser um numero.' })
    .int('API_PORT precisa ser um numero inteiro.')
    .positive('API_PORT precisa ser maior que zero.')
    .max(65535, 'API_PORT precisa ser no maximo 65535.')
    .default(3333),

  API_URL: z.string().url('API_URL precisa ser uma URL valida, ex.: http://localhost:3333'),

  WEB_URL: webUrlSchema,

  DATABASE_URL: z
    .string()
    .min(1, 'DATABASE_URL e obrigatoria. Copie .env.example para .env ou rode `pnpm setup`.')
    .regex(/^postgres(ql)?:\/\//, 'DATABASE_URL precisa comecar com postgresql:// ou postgres://.'),

  REDIS_URL: z
    .string()
    .min(1, 'REDIS_URL e obrigatoria. Copie .env.example para .env ou rode `pnpm setup`.')
    .regex(/^rediss?:\/\//, 'REDIS_URL precisa comecar com redis:// ou rediss://.'),

  /** DEC-008. `fake` localmente — ambientes.md#modo-fake. */
  AUTH_PROVIDER: providerSchema,
  /**
   * Segredo do Better Auth — ADR-0002 (opcao D), NR-084.
   *
   * Opcional AQUI e obrigatoria LA: quem exige e `criarIdentidade`, e so quando
   * `AUTH_PROVIDER=better-auth`. Torna-la obrigatoria neste schema barraria o
   * boot local, onde o provedor e o falso e este valor nao existe — mesmo
   * criterio de `SECRETS_KEY`.
   *
   * Os 32 caracteres sao o piso que a propria biblioteca avisa em log quando
   * nao e atendido. Conferir aqui transforma um aviso que ninguem le numa
   * recusa de subir.
   */
  BETTER_AUTH_SECRET: opcionalNaoVazia.refine(
    (v: string | undefined) => v === undefined || v.length >= 32,
    { message: 'BETTER_AUTH_SECRET precisa de pelo menos 32 caracteres.' },
  ),
  /**
   * Comprimento nao e validado aqui: politica de segredo forte e decisao do
   * adapter de autenticacao (DEC-008), nao deste pacote.
   */
  JWT_SECRET: z.string().min(1, 'JWT_SECRET e obrigatoria. Defina um valor em .env.'),

  /**
   * Chave de 32 bytes em base64 que cifra os segredos de lojista — RNF-022.
   *
   * Opcional: sem ela a api sobe e a configuracao de emissao fiscal fica
   * indisponivel, o que e melhor que nao subir. A rota recusa com mensagem
   * propria, e `lerChaveDeSegredo` (em `db`) confere tamanho e forca — validar
   * nos dois lugares daria duas respostas para "esta chave serve".
   */
  SECRETS_KEY: opcionalNaoVazia,

  /**
   * A pasta das fotos de produto e dos anexos de chamado — NR-285, DEC-030.
   *
   * Em producao o compose aponta para uma pasta do host, fora do container.
   * `.dev` e ignorada pelo git.
   */
  ARQUIVOS_DIR: opcionalNaoVazia.pipe(z.string().default('.dev/arquivos')),

  /**
   * Assistente — ADR-0010, revisada em 2026-10-01.
   *
   * `OPENAI_API_KEY` ausente nao e erro de parse: a API sobe e o assistente
   * fica desligado (`motivoDoAgenteIndisponivel` em `apps/api`). Nao ha
   * reconhecedor no lugar do modelo. Um `AGENT_PROVIDER` antigo no ambiente
   * e ignorado pelo Zod (o schema nao e strict) e nao religa modo nenhum.
   */
  OPENAI_API_KEY: opcionalNaoVazia,
  AGENT_MODEL: z.string().min(1).default(DEFAULT_AGENT_MODEL),
  /**
   * Porteiro do harness (FR-001b / NR-060).
   *
   * `1` libera o Mastra Studio quando `NODE_ENV=production` (staging com env
   * proximo de prod). Ausente, vazio ou `0` = Studio desligado em producao.
   * Nao-producao nao precisa desta flag. NAO decide o assistente do lojista
   * (web e WhatsApp): esse monta so com a chave — NR-254.
   */
  AGENT_HARNESS: z.preprocess((v) => {
    if (v === undefined || v === '' || v === '0') return false
    if (v === '1') return true
    return v
  }, z.boolean().default(false)),
  /**
   * Caminho do arquivo de presets do harness Studio (NR-121).
   *
   * Opcional: ausente ou vazio aponta para `packages/agent/studio/presets.json`
   * (relativo a raiz do repo). IDs reais de fixture ficam fora do git.
   */
  AGENT_STUDIO_PRESETS: z.preprocess((v) => {
    if (v === undefined) return DEFAULT_AGENT_STUDIO_PRESETS
    if (typeof v === 'string' && v.trim() === '') return DEFAULT_AGENT_STUDIO_PRESETS
    return v
  }, z.string().min(1)),
  /**
   * Teto de IA por loja e por mes, em centavos de DOLAR — RNF-073, FR-020.
   * Ausente ou vazio = sem teto. A moeda esta no nome porque o custo gravado e
   * a fatura sao em dolar.
   */
  AGENT_MONTHLY_BUDGET_USD_CENTS: z.preprocess((v) => {
    if (v === undefined || v === '') return undefined
    return v
  }, z.coerce.number().int().positive().optional()),
  /**
   * Reais por dolar, para a M7 (custo de IA sobre a mensalidade) — NR-410.
   * Ausente = a metrica fica sem dado: a api nunca consulta cambio. A faixa
   * recusa o valor digitado em centavos (540). A virgula vale: `5,40` so se le
   * de um jeito, e uma metrica opcional nao pode impedir a api de subir por ela.
   */
  USD_BRL_RATE: z.preprocess((v) => {
    if (v === undefined || v === '') return undefined
    return typeof v === 'string' ? v.replace(',', '.') : v
  }, z.coerce.number().min(1).max(100).optional()),
  /**
   * Aposentada na NR-409: contava etapas de modelo, e nunca disse a moeda. Lida
   * so para a api avisar que ela nao tem mais efeito.
   */
  AGENT_MONTHLY_BUDGET_CENTS: opcionalNaoVazia,

  /**
   * Chave provisoria de `/admin/lista-vip*` — NR-111.
   *
   * Antes de existir o primeiro Super Admin, quem manda esta chave no
   * cabecalho `x-waitlist-admin-key` entra sem sessao. Opcional: ausente,
   * so o caminho normal (sessao + isPlatformAdmin) funciona — mesmo criterio
   * de `SECRETS_KEY`, uma funcionalidade a menos e melhor que travar o boot.
   */
  WAITLIST_ADMIN_KEY: opcionalNaoVazia,

  /**
   * Periodo de teste e tolerancia da assinatura — RF-110, RF-116, NR-063.
   *
   * **Sem default de proposito.** Prazo de teste, aviso e tolerancia sao a
   * QST-002, ainda em aberto (DEC-010): escrever um numero aqui seria inventar
   * decisao de produto e, pior, escondê-la num arquivo de configuracao onde
   * ninguem procuraria por ela.
   *
   * Ausentes, a api sobe e o cadastro de empresa continua funcionando — a
   * empresa so nasce sem assinatura, que e o estado que `getSubscription`
   * trata como "pode lancar". Mesmo criterio de `SECRETS_KEY`: uma
   * funcionalidade a menos e melhor que nao subir.
   *
   * Os tres andam juntos: meio periodo de teste configurado seria um teste que
   * comeca e nunca avisa que vai acabar.
   */
  BILLING_TRIAL_DAYS: diasOpcionais,
  BILLING_TRIAL_WARNING_DAYS: diasOpcionais,
  /** Zero e valido: significa bloquear no vencimento, sem tolerancia. */
  BILLING_GRACE_DAYS: diasOuZeroOpcional,
  /**
   * Os dias de aviso reforcado DEPOIS da tolerancia e antes do bloqueio.
   *
   * A QST-002 pede "tolerancia de 8 dias e, depois dela, mais 6 dias de aviso
   * antes do bloqueio": o bloqueio vem na soma dos dois. Ausente vale zero —
   * bloqueia no fim da tolerancia.
   */
  BILLING_BLOCK_WARNING_DAYS: diasOuZeroOpcional,
  /** Plano em que o teste roda. Texto, como `subscriptions.plan_code`. */
  BILLING_TRIAL_PLAN: opcionalNaoVazia,

  /**
   * Chave da CONTA-PAI no Asaas — ADR-0004, NR-063.
   *
   * E com ela que a NOSSA mensalidade e cobrada do lojista. Nao confundir com
   * a chave da subconta de cada loja, que cobra as vendas DELA e mora
   * cifrada em `company_payment_credentials` — uma e env global, a outra e
   * segredo por empresa, e trocar as duas faria a mensalidade cair na conta do
   * proprio lojista.
   *
   * Opcional: sem ela a rota de webhook da assinatura responde 503 e o resto
   * do sistema sobe. Mesmo criterio de `SECRETS_KEY`.
   */
  ASAAS_API_KEY: opcionalNaoVazia,

  /**
   * Qual Asaas a api chama — NR-182.
   *
   * Separado de `NODE_ENV` de proposito: o servidor de dev roda com
   * `NODE_ENV=production` (build de producao) e precisa falar com o SANDBOX.
   * Amarrado ao `NODE_ENV`, uma chave de sandbox no servidor seria recusada
   * pelo Asaas de producao. Ausente, vale a regra antiga: producao fora do
   * desenvolvimento, sandbox nele.
   */
  ASAAS_AMBIENTE: z.enum(['sandbox', 'producao']).optional(),

  /**
   * Token principal da conta de REVENDA da EiBuddy na Focus NFe — NR-183.
   *
   * Com ele a api cadastra a empresa de cada loja na Focus (certificado, CSC,
   * endereco) e recebe os tokens de emissao dela. Opcional: sem ele, a loja
   * continua gravando certificado e CSC, e a tela avisa que o cadastro na Focus
   * ainda nao esta disponivel. Mesmo criterio de `ASAAS_API_KEY`.
   */
  FOCUS_REVENDA_TOKEN: opcionalNaoVazia,

  /**
   * Em qual ambiente da Focus a api CONSULTA notas — NR-183. O mesmo do
   * worker, que emite. Homologacao NAO tem validade fiscal, e e o padrao de
   * proposito: producao so quando alguem disser.
   */
  FISCAL_AMBIENTE: z.enum(['homologacao', 'producao']).default('homologacao'),

  /**
   * De onde sai a nota — o MESMO do worker (DEC-004). NR-246.
   *
   * A api nao emite, mas consulta e cancela a NFS-e. Antes ela decidia so pela
   * `SECRETS_KEY`: com a chave, ia a Focus mesmo com o worker emitindo no
   * falso — e a consulta de uma nota que so existe no falso, de uma empresa
   * sem token, derrubava a tela com 500. Com `fake`, a api nao fala com
   * provedor nenhum, como o worker.
   */
  FISCAL_PROVIDER: z.enum(['fake', 'focusnfe']).default('fake'),

  /**
   * Endereco PUBLICO da api, de onde a Focus alcanca o gatilho da NFS-e —
   * NR-245. Ex.: `https://api.eibuddy.com.br`, sem barra no fim.
   *
   * Nao e o `API_URL`: em producao esse aponta para a rede interna do compose
   * (`http://api:3333`), que a Focus nao enxerga. Opcional: sem ele nenhum
   * gatilho e cadastrado, e a nota segue acompanhada so pela consulta do
   * worker — que e o plano B de qualquer jeito.
   *
   * So HTTPS: o aviso leva no cabecalho o segredo do gatilho.
   */
  FOCUS_WEBHOOK_BASE_URL: enderecoPublico('FOCUS_WEBHOOK_BASE_URL'),

  /**
   * O mesmo endereco PUBLICO, de onde o Asaas avisa do pagamento da mensalidade
   * — NR-266. Tambem nao e o `API_URL`: a NR-263 usou ele, e em producao o
   * webhook nunca seria cadastrado.
   *
   * Opcional: sem ele o pagamento so e visto pela tela aberta ou na varredura
   * do dia seguinte, e a conferencia do deploy diz isso.
   */
  ASAAS_WEBHOOK_BASE_URL: enderecoPublico('ASAAS_WEBHOOK_BASE_URL'),

  /**
   * Segredo do webhook do Asaas — RNF-028, NR-044.
   *
   * Da PLATAFORMA e nao da loja: o corpo precisa ser verificado antes de se
   * saber de qual empresa ele fala. Ausente, o adapter recusa TODO webhook em
   * vez de aceitar sem conferir.
   */
  ASAAS_WEBHOOK_AUTH_TOKEN: opcionalNaoVazia,

  /**
   * WhatsApp — Meta Cloud API — ADR-0014, NR-046.
   *
   * `fake` e o padrao (CI e local). Com `meta`, a rota do webhook exige token,
   * phone number id, App Secret e verify token; ausentes aqui, a api SOBE e a
   * rota responde 503 — mesmo criterio de `ASAAS_WEBHOOK_AUTH_TOKEN`.
   *
   * `WHATSAPP_WEBHOOK_SECRET` e o App Secret do HMAC `X-Hub-Signature-256`,
   * nao o Bearer de envio (`WHATSAPP_API_TOKEN`). O id da conta WhatsApp
   * Business nao e variavel de ambiente: o adapter usa o Phone Number ID.
   */
  ...emailEnvShape,

  /**
   * Quem recebe o aviso de nova candidatura de Parceiro — NR-114.
   *
   * Sem ele, a candidatura so aparecia para quem abrisse o painel por conta
   * propria (achado do QA). Vazio = sem aviso: a fila do painel continua
   * sendo a fonte, e o cadastro nao depende de e-mail nenhum.
   */
  AVISO_PARCEIRO_EMAIL: opcionalNaoVazia.pipe(
    z.email('AVISO_PARCEIRO_EMAIL precisa ser um e-mail.').optional(),
  ),

  WHATSAPP_PROVIDER: z.enum(['fake', 'meta']).default('fake'),
  WHATSAPP_API_TOKEN: opcionalNaoVazia,
  WHATSAPP_PHONE_NUMBER_ID: opcionalNaoVazia,
  WHATSAPP_WEBHOOK_SECRET: opcionalNaoVazia,
  WHATSAPP_VERIFY_TOKEN: opcionalNaoVazia,

  /**
   * Para onde o adapter da Meta envia — NR-418. Existe para apontar para o Fake
   * WhatsApp em desenvolvimento e teste; vazio e o oficial.
   */
  WHATSAPP_API_BASE_URL: opcionalNaoVazia.pipe(
    z
      .url({
        protocol: /^https?$/,
        error: 'WHATSAPP_API_BASE_URL precisa ser uma URL http:// ou https://.',
      })
      .transform((v) => v.replace(/\/+$/, ''))
      .default(META_API_URL),
  ),

  ...observabilityEnvShape,
  ...providerFaultsEnvShape,
  ...usageEventsEnvShape,
})

/**
 * Em producao so o endereco oficial da Meta — NR-418, spec 015 FR-004.
 *
 * Outro endereco receberia o token de envio e a conversa das lojas. Vale mesmo
 * com `WHATSAPP_PROVIDER=fake`: a variavel esquecida no servidor esperaria
 * calada ate alguem ligar o canal. A mensagem nao repete o valor recebido.
 */
export const apiEnvSchema = apiEnvFields
  .refine((env) => env.NODE_ENV !== 'production' || env.WHATSAPP_API_BASE_URL === META_API_URL, {
    path: ['WHATSAPP_API_BASE_URL'],
    message: `em producao so pode ser ${META_API_URL}. Apague a variavel do servidor.`,
  })
  .refine(providerFaultsAllowed, PROVIDER_FAULTS_REFUSAL)

export type ApiEnv = z.infer<typeof apiEnvSchema>

/** Valida `process.env` para `apps/api`. Chame uma vez, no topo do processo. */
export function loadApiEnv(source: NodeJS.ProcessEnv = process.env): ApiEnv {
  return parseEnv(apiEnvSchema, source, '@na-regua/api')
}
