import { join } from 'node:path'
import { defineConfig, devices } from '@playwright/test'
import { JOURNEYS, SCREENS, SCREEN_SWEEP, idsOf, type ScreenId, type SelectionId } from './matrix'
import { APP_FOLDER, routesOf } from './routes'
import { WEB_URL, servers } from './servers'

/**
 * Campanha de QA — spec 015. Suite completa, so a mando: `pnpm qa` ou o botao no
 * GitHub. Fica fora do `playwright.config.ts` da raiz de proposito: um `project`
 * novo la rodaria no PR (`pnpm test:e2e`), que so tem o caminho critico.
 */
const OUTPUT = join(__dirname, 'output')

/** Quem escolhe e o `qa/run.ts`, que ja conferiu os nomes. */
const journey = process.env.QA_JOURNEY as SelectionId | undefined
const screen = process.env.QA_SCREEN as ScreenId | undefined
const screens = screen === undefined ? idsOf(SCREENS) : [screen]

/** O que o relatorio espera ver: as jornadas, as demais telas ou as duas coisas. */
function expected() {
  if (journey === undefined) return { journeys: idsOf(JOURNEYS), routes: routesOf(APP_FOLDER) }
  if (journey === SCREEN_SWEEP) return { journeys: [], routes: routesOf(APP_FOLDER) }
  return { journeys: [journey] }
}

const DEVICE: Record<ScreenId, (typeof devices)[string] | undefined> = {
  desktop: devices['Desktop Chrome'],
  celular: devices['Pixel 7'],
}

export default defineConfig({
  testDir: './journeys',
  outputDir: join(OUTPUT, 'results'),
  /* Um por vez: todos cadastram loja na mesma api, que limita cadastro por minuto. */
  workers: 1,
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  /* Falhou uma vez e passou na outra e "instavel" no relatorio, nunca verde calado. */
  retries: 1,
  timeout: 180_000,
  expect: { timeout: 15_000 },
  ...(journey === undefined ? {} : { grep: new RegExp(`@${journey}(\\s|$)`, 'u') }),
  reporter: [
    ['list'],
    [
      './reporter.ts',
      {
        outputDir: join(OUTPUT, 'report'),
        ...expected(),
        screens,
        partial: process.env.QA_PARTIAL === 'yes',
      },
    ],
  ],
  use: {
    baseURL: WEB_URL,
    /* Botao que nao atende falha logo e com o nome dele, e nao no prazo do teste. */
    actionTimeout: 15_000,
    locale: 'pt-BR',
    timezoneId: 'America/Sao_Paulo',
    /* Texto no meio de um esmaecer tem contraste de passagem. */
    contextOptions: { reducedMotion: 'reduce' },
    /* Ligados sempre: o Playwright so guardaria a prova da falha INESPERADA, e o
       erro conhecido tambem precisa dela. O relatorio copia so a das falhas. */
    video: 'on',
    screenshot: 'on',
    trace: 'retain-on-failure',
    ...(process.env.PW_CHROMIUM_PATH
      ? { launchOptions: { executablePath: process.env.PW_CHROMIUM_PATH } }
      : {}),
  },
  projects: screens.map((name) => ({ name, use: { ...DEVICE[name] } })),
  ...servers(),
})
