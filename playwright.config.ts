import { defineConfig, devices } from '@playwright/test'
import { USAGE_EVENTS_ENV } from './e2e/posthog-falso'

/**
 * E2E no navegador — NR-049, `docs/engenharia/testes.md`.
 *
 * Os fluxos 1 e 2 do caminho critico, pela TELA: login, BFF, api, Postgres. O
 * que roda por baixo e o de verdade — nenhuma rota falsa, nenhum dado de
 * exemplo. O fluxo 3 continua na api (`apps/api/src/e2e`), porque o envio pelo
 * WhatsApp ainda e o remetente falso.
 *
 * Localmente reaproveita o `pnpm dev` que estiver no ar (o fluxo 8 precisa do
 * worker tambem). Na CI, sobe api, web e worker a partir do build (`webServer`).
 */
const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:3000'
const API = process.env.E2E_API_URL ?? 'http://localhost:3333'

export default defineConfig({
  testDir: './e2e',
  /* Um fluxo por vez: os dois cadastram lojas e vendem, e em paralelo
     disputariam a mesma api de desenvolvimento sem ganho nenhum. */
  workers: 1,
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  /* Uma nova tentativa na CI, e so la: E2E que precisa de mais que isso esta
     quebrado, e a regra da casa e nao esconder teste instavel. */
  retries: process.env.CI ? 1 : 0,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: BASE,
    locale: 'pt-BR',
    timezoneId: 'America/Sao_Paulo',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        /* Na sessao de nuvem o Chromium ja vem instalado fora do cache do
           Playwright; na CI, `playwright install` resolve sozinho. */
        ...(process.env.PW_CHROMIUM_PATH
          ? { launchOptions: { executablePath: process.env.PW_CHROMIUM_PATH } }
          : {}),
      },
    },
  ],
  webServer: process.env.CI
    ? [
        {
          command: 'pnpm --filter @na-regua/api start',
          env: USAGE_EVENTS_ENV,
          url: `${API}/health`,
          timeout: 120_000,
          reuseExistingServer: false,
        },
        {
          command: 'pnpm --filter @na-regua/web start',
          url: BASE,
          timeout: 120_000,
          reuseExistingServer: false,
        },
        /* O worker, para a NFS-e (fluxo 8): ela e assincrona, e quem a envia e
           consulta e a fila. Sem porta HTTP — pronto e a linha que ele escreve
           ao subir. */
        {
          command: 'pnpm --filter @na-regua/worker start',
          env: USAGE_EVENTS_ENV,
          wait: { stdout: /"msg":"worker iniciado"/ },
          timeout: 120_000,
          reuseExistingServer: false,
        },
      ]
    : undefined,
})
