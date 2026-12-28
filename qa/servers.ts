import type { PlaywrightTestConfig } from '@playwright/test'

/**
 * O sistema da campanha: api, Buddy, web e worker do build, em portas proprias, para nao
 * disputar com o `pnpm dev` aberto. Com `E2E_BASE_URL`, usa o que ja esta no ar.
 */
const LOCAL_HOSTS = ['localhost', '127.0.0.1']
const API_PORT = '3933'
const WEB_PORT = '3900'
export const API_URL = `http://localhost:${API_PORT}`

/**
 * O Buddy da campanha: o assistente e o webhook do WhatsApp com o modelo dublê, que
 * a api nao aceita. O site fala com ele, e o que nao e do Buddy segue para a api.
 */
const BUDDY_PORT = '3934'
export const BUDDY_URL = `http://127.0.0.1:${BUDDY_PORT}`

/** O WhatsApp de mentira, que cada teste sobe. As credenciais so valem entre os dois. */
export const FAKE_WHATSAPP = {
  port: 3935,
  phoneNumberId: '100000000000427',
  apiToken: 'qa-envio-do-whatsapp',
  appSecret: 'qa-assinatura-do-whatsapp',
  verifyToken: 'qa-cadastro-do-webhook',
}

/** O que o provedor de pagamento manda para provar que o aviso é dele. De descarte. */
export const PAYMENT_NOTICE_TOKEN = 'qa-aviso-de-pagamento'

export const WEB_URL = process.env.E2E_BASE_URL ?? `http://localhost:${WEB_PORT}`

if (!LOCAL_HOSTS.includes(new URL(WEB_URL).hostname)) {
  throw new Error('A campanha só roda contra a própria máquina: ela cadastra lojas e vende.')
}

/**
 * Vence o `.env` de quem roda: nenhum provedor de verdade e chamado, mesmo que a
 * maquina tenha as chaves. Os prazos da mensalidade sao os do E2E do PR.
 */
const ENV = {
  API_PORT,
  API_URL,
  WEB_URL,
  AUTH_PROVIDER: 'fake',
  PAYMENTS_PROVIDER: 'fake',
  BILLING_PROVIDER: 'fake',
  FISCAL_PROVIDER: 'fake',
  BANKING_PROVIDER: 'fake',
  WHATSAPP_PROVIDER: 'fake',
  EMAIL_PROVIDER: 'log',
  ASAAS_API_KEY: '',
  ASAAS_WEBHOOK_AUTH_TOKEN: PAYMENT_NOTICE_TOKEN,
  FOCUS_REVENDA_TOKEN: '',
  WHATSAPP_API_TOKEN: '',
  OPENAI_API_KEY: '',
  /* Deixa o teste derrubar um provedor falso (NR-422). Sozinha, nao muda nada. */
  PROVIDER_FAULTS: '1',
  SENTRY_DSN: '',
  USAGE_EVENTS_ENABLED: 'false',
  POSTHOG_PROJECT_KEY: '',
  POSTHOG_DELETION_KEY: '',
  DISCORD_ALERTS_WEBHOOK_URL: '',
  BILLING_TRIAL_DAYS: '16',
  BILLING_TRIAL_WARNING_DAYS: '6',
  BILLING_GRACE_DAYS: '8',
  BILLING_BLOCK_WARNING_DAYS: '6',
  BILLING_TRIAL_PLAN: 'completo',
}

const BUDDY_ENV = {
  ...ENV,
  BUDDY_PORT,
  WHATSAPP_PROVIDER: 'meta',
  WHATSAPP_API_BASE_URL: `http://127.0.0.1:${FAKE_WHATSAPP.port}`,
  WHATSAPP_PHONE_NUMBER_ID: FAKE_WHATSAPP.phoneNumberId,
  WHATSAPP_API_TOKEN: FAKE_WHATSAPP.apiToken,
  WHATSAPP_WEBHOOK_SECRET: FAKE_WHATSAPP.appSecret,
  WHATSAPP_VERIFY_TOKEN: FAKE_WHATSAPP.verifyToken,
}

const common = { env: ENV, timeout: 120_000, reuseExistingServer: false }

export const servers = (): Pick<PlaywrightTestConfig, 'webServer'> =>
  process.env.E2E_BASE_URL
    ? {}
    : {
        webServer: [
          { ...common, command: 'pnpm --filter @na-regua/api start', url: `${API_URL}/health` },
          {
            ...common,
            env: BUDDY_ENV,
            command:
              'pnpm --filter @na-regua/api exec tsx --env-file-if-exists=../../.env src/local-chat/campaign-server.ts',
            url: `${BUDDY_URL}/campanha/modelo`,
          },
          {
            ...common,
            env: { ...ENV, API_URL: BUDDY_URL, PORT: WEB_PORT },
            command: 'pnpm --filter @na-regua/web start',
            url: WEB_URL,
          },
          {
            ...common,
            command: 'pnpm --filter @na-regua/worker start',
            wait: { stdout: /"msg":"worker iniciado"/ },
          },
        ],
      }
