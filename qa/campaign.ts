import { test as base, type TestInfo } from '@playwright/test'
import {
  CONDITIONS,
  JOURNEYS,
  SCREENS,
  SCREEN_SWEEP,
  idsOf,
  type ConditionId,
  type JourneyId,
  type ScreenId,
} from './matrix'
import { assertTriageExists } from './triage'

/** O que o teste conta ao relatorio, pelas `annotations` do Playwright. */
export const ANNOTATION = {
  cell: 'celula',
  route: 'tela',
  declared: 'conhecido-declarado',
  confirmed: 'conhecido',
  fixed: 'corrigido',
  unseen: 'nao-apareceu',
} as const

export type KnownError = {
  /** O registro em docs/processo/triagem, ex.: `TRI-012`. */
  triage: string
  /**
   * Trecho da mensagem com que o teste falha hoje. Sem ele, qualquer outra falha
   * na mesma celula passaria por conhecida, e o erro novo ficaria escondido.
   */
  error: string
  /** So nestas telas. Sem isto, em todas. */
  screens?: ScreenId[]
}

type CellOptions = {
  journey: JourneyId
  condition: ConditionId
  known?: KnownError[]
}

type TestDetails = { tag: string[]; annotation: { type: string; description: string }[] }

function declarations(known: KnownError[]): TestDetails['annotation'] {
  for (const { triage, error } of known) {
    assertTriageExists(triage)
    if (error.trim() === '') throw new Error(`${triage}: diga o trecho do erro esperado.`)
  }
  return known.map((k) => ({ type: ANNOTATION.declared, description: JSON.stringify(k) }))
}

/** Marca o teste como uma celula da matriz: `test('...', cell({ ... }), async ({ page }) => ...)`. */
export function cell({ journey, condition, known = [] }: CellOptions): TestDetails {
  return {
    tag: [`@${journey}`, `@${condition}`],
    annotation: [
      { type: ANNOTATION.cell, description: `${journey}/${condition}` },
      ...declarations(known),
    ],
  }
}

/** Marca o teste como a verificacao de uma tela fora das jornadas. */
export function screenCheck(route: string, known: KnownError[] = []): TestDetails {
  return {
    tag: [`@${SCREEN_SWEEP}`],
    annotation: [{ type: ANNOTATION.route, description: route }, ...declarations(known)],
  }
}

/** Celula que nao faz sentido. O motivo vai para o relatorio. */
export function notApplicable(
  options: Pick<CellOptions, 'journey' | 'condition'> & { reason: string; screens?: ScreenId[] },
): void {
  const { reason, screens = idsOf(SCREENS) } = options
  if (reason.trim() === '') throw new Error('Diga por que a célula não se aplica.')
  const title = `${JOURNEYS[options.journey]}, ${CONDITIONS[options.condition]}: não se aplica`
  test(title, cell(options), () => {
    test.skip(screens.includes(test.info().project.name as ScreenId), reason)
    throw new Error('Esta tela não foi declarada: escreva o teste dela ou diga o motivo.')
  })
}

const declaredIn = (info: TestInfo): KnownError[] =>
  info.annotations
    .filter((a) => a.type === ANNOTATION.declared)
    .map((a) => JSON.parse(a.description ?? '') as KnownError)
    .filter((k) => k.screens === undefined || k.screens.includes(info.project.name as ScreenId))

/** O Playwright pinta a mensagem para o terminal; comparar exige o texto puro. */
export const plainText = (message: string): string =>
  // eslint-disable-next-line no-control-regex
  message.replace(/\u001b\[[0-9;]*m/gu, '')

/**
 * Decide, no fim do teste, se a falha e a que ja conhecemos. So vira "falha
 * esperada" quando TODOS os erros do teste sao conhecidos: um erro a mais deixa a
 * celula vermelha.
 */
function settleKnownErrors(info: TestInfo): void {
  const known = declaredIn(info)
  if (known.length === 0 || info.status === 'skipped' || info.status === 'interrupted') return

  const messages = info.errors.map((e) => plainText(e.message ?? e.value ?? ''))
  const isKnown = (message: string) => known.some((k) => message.includes(k.error))
  if (!messages.every(isKnown)) return

  const hits = known.filter((k) => messages.some((m) => m.includes(k.error)))
  const missing = known.filter((k) => !hits.includes(k))
  const note = (type: string, errors: KnownError[]) =>
    info.annotations.push(...errors.map((k) => ({ type, description: k.triage })))

  note(ANNOTATION.confirmed, hits)
  /* Se outro erro parou o teste antes, nao da para dizer que este foi corrigido. */
  note(hits.length > 0 ? ANNOTATION.unseen : ANNOTATION.fixed, missing)
  if (hits.length > 0) info.expectedStatus = info.status ?? 'failed'
}

export const test = base.extend<{ knownErrors: void }>({
  knownErrors: [
    // eslint-disable-next-line no-empty-pattern -- o Playwright exige a desestruturacao
    async ({}, use, info) => {
      await use()
      settleKnownErrors(info)
    },
    { auto: true },
  ],
})

export { expect } from '@playwright/test'
