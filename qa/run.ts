import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { parseArgs } from 'node:util'
import { JOURNEYS, SCREENS, SCREEN_SWEEP, idsOf } from './matrix'

/**
 * `pnpm qa`, `pnpm qa --journey pdv --screen celular`. O que vier depois de `--`
 * vai para o Playwright: `pnpm qa -- --headed`.
 */
function choose(name: string, value: string | undefined, allowed: string[]): string | undefined {
  if (value === undefined || allowed.includes(value)) return value
  console.error(`--${name} "${value}" não existe. Use: ${allowed.join(', ')}.`)
  process.exit(2)
}

const { values, positionals } = parseArgs({
  options: { journey: { type: 'string' }, screen: { type: 'string' } },
  allowPositionals: true,
})
const journey = choose('journey', values.journey, [...idsOf(JOURNEYS), SCREEN_SWEEP])
const screen = choose('screen', values.screen, idsOf(SCREENS))

const cli = join(dirname(require.resolve('@playwright/test/package.json')), 'cli.js')
/* Sem teste na selecao, o relatorio ainda sai: e ele que reprova a rodada vazia. */
const args = ['test', '--config', join(__dirname, 'playwright.config.ts'), '--pass-with-no-tests']
const { status } = spawnSync(process.execPath, [cli, ...args, ...positionals], {
  stdio: 'inherit',
  env: {
    ...process.env,
    ...(journey === undefined ? {} : { QA_JOURNEY: journey }),
    ...(screen === undefined ? {} : { QA_SCREEN: screen }),
    ...(positionals.length === 0 ? {} : { QA_PARTIAL: 'yes' }),
  },
})
process.exit(status ?? 1)
