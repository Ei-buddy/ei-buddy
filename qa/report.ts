import {
  CONDITIONS,
  JOURNEYS,
  SCREENS,
  idsOf,
  type ConditionId,
  type JourneyId,
  type ScreenId,
} from './matrix'

export type Outcome =
  'new' | 'unstable' | 'not-run' | 'fixed' | 'known' | 'passed' | 'not-applicable'

export type Evidence = { label: string; path: string }

export type CaseResult = {
  title: string
  /** Arquivo e linha, para rodar so este caso. */
  location: string
  /** Sem celula nem tela, o teste aparece em "Fora da matriz". */
  cell?: { journey: JourneyId; condition: ConditionId }
  /** A tela fora das jornadas que o teste confere. */
  route?: string
  screen: ScreenId
  outcome: Outcome
  known: string[]
  fixed: string[]
  /** Citados pelo teste, mas outro erro pode te-los escondido nesta rodada. */
  unseen: string[]
  reason?: string
  errors: string[]
  evidence: Evidence[]
  seconds: number
}

export type Round = {
  startedAt: string
  commit?: string
  journeys: JourneyId[]
  screens: ScreenId[]
  /** As telas do site, quando a rodada inclui as demais telas. */
  routes?: string[]
  /** Rodada com filtro extra: celula em branco pode ter teste que nao foi chamado. */
  partial: boolean
  cases: CaseResult[]
  /** Falhas fora de um teste: arquivo que nao carrega, servidor que nao sobe. */
  problems: string[]
  triage: Record<string, { title: string; severity: string }>
}

export type Links = {
  evidence: (path: string) => string
  triage: (id: string) => string
}

/** Quando a celula tem varios casos, vale o que mais pede atencao. */
const MOST_URGENT_FIRST: Outcome[] = [
  'new',
  'unstable',
  'not-run',
  'fixed',
  'known',
  'passed',
  'not-applicable',
]

const OUTCOME_LABEL: Record<Outcome, string> = {
  new: '**ERRO NOVO**',
  unstable: 'instável',
  'not-run': 'não terminou',
  fixed: 'CORRIGIDO',
  known: 'conhecido',
  passed: 'passou',
  'not-applicable': 'não se aplica',
}

export const ranSomething = (round: Round): boolean =>
  round.cases.some((c) => c.outcome !== 'not-run')

/** Vermelho e erro novo, falha fora dos testes, teste sem terminar ou rodada vazia. */
export const isRoundApproved = (round: Round): boolean =>
  round.problems.length === 0 &&
  ranSomething(round) &&
  round.cases.every((c) => c.outcome !== 'new' && c.outcome !== 'not-run')

const unique = (values: string[]): string[] => [...new Set(values)].sort()

/* Com filtro, ou sem a rodada comecar, nao se sabe o que tem teste. */
const isUncertain = (round: Round): boolean => round.partial || round.problems.length > 0

export const routesWithoutCheck = (round: Round): string[] =>
  isUncertain(round)
    ? []
    : (round.routes ?? []).filter((route) => round.cases.every((c) => c.route !== route))

function cellText(round: Round, cases: CaseResult[], blank = 'não coberta'): string {
  const outcome = MOST_URGENT_FIRST.find((o) => cases.some((c) => c.outcome === o))
  if (outcome === undefined) return isUncertain(round) ? 'não rodou' : blank
  const cited = unique(
    cases.flatMap((c) => (outcome === 'fixed' ? c.fixed : outcome === 'known' ? c.known : [])),
  )
  return cited.length === 0
    ? OUTCOME_LABEL[outcome]
    : `${OUTCOME_LABEL[outcome]} ${cited.join(', ')}`
}

/** O texto vem da tela e do erro: nao pode quebrar a tabela nem virar HTML. */
const safe = (text: string): string =>
  text
    .replace(/[\r\n]+/gu, ' ')
    .replace(/&/gu, '&amp;')
    .replace(/</gu, '&lt;')
    .replace(/[|`*_[\]\\]/gu, (c) => `\\${c}`)

const table = (head: string[], rows: string[][]): string[] => [
  `| ${head.join(' | ')} |`,
  `| ${head.map(() => '---').join(' | ')} |`,
  ...rows.map((r) => `| ${r.join(' | ')} |`),
  '',
]

function placeOf(c: CaseResult): string {
  const screen = SCREENS[c.screen]
  if (c.route !== undefined) return `Tela ${safe(c.route)} (${screen})`
  if (c.cell === undefined) return `Fora da matriz (${screen})`
  return `${JOURNEYS[c.cell.journey]}, ${CONDITIONS[c.cell.condition].toLowerCase()} (${screen})`
}

/** Quantas verificacoes tiveram resultado, e de quantas. */
function coverage(round: Round): string[] {
  const done = round.cases.filter((c) => c.outcome !== 'not-run')
  const sentences: string[] = []
  if (round.journeys.length > 0) {
    const cells = round.journeys.length * round.screens.length * idsOf(CONDITIONS).length
    const covered = new Set(
      done
        .filter((c) => c.cell !== undefined)
        .map((c) => `${c.cell?.journey}/${c.cell?.condition}/${c.screen}`),
    ).size
    sentences.push(`${covered} de ${cells} células com resultado.`)
  }
  const routes = round.routes ?? []
  if (routes.length > 0) {
    const covered = new Set(
      done.filter((c) => c.route !== undefined).map((c) => `${c.route} ${c.screen}`),
    ).size
    const total = routes.length * round.screens.length
    sentences.push(`${covered} de ${total} verificações de tela com resultado.`)
  }
  return sentences
}

function journeyTables(round: Round): string[] {
  if (round.journeys.length === 0) return []
  return round.screens.flatMap((screen) => [
    `## ${SCREENS[screen]}`,
    '',
    ...table(
      ['Jornada', ...idsOf(CONDITIONS).map((id) => CONDITIONS[id])],
      round.journeys.map((journey) => [
        JOURNEYS[journey],
        ...idsOf(CONDITIONS).map((condition) =>
          cellText(
            round,
            round.cases.filter(
              (c) =>
                c.screen === screen &&
                c.cell?.journey === journey &&
                c.cell.condition === condition,
            ),
          ),
        ),
      ]),
    ),
  ])
}

function routeTable(round: Round): string[] {
  const routes = round.routes ?? []
  if (routes.length === 0) return []
  return [
    '## Demais telas',
    '',
    ...table(
      ['Tela', ...round.screens.map((screen) => SCREENS[screen])],
      routes.map((route) => [
        safe(route),
        ...round.screens.map((screen) =>
          cellText(
            round,
            round.cases.filter((c) => c.screen === screen && c.route === route),
            '**sem verificação**',
          ),
        ),
      ]),
    ),
  ]
}

export function renderReport(round: Round, links: Links): string {
  const { cases } = round
  /* A pasta vai no texto: no resumo do GitHub todo link leva ao mesmo arquivo zip. */
  const evidenceOf = (c: CaseResult) =>
    c.evidence.length === 0
      ? '—'
      : `${c.evidence[0]?.path.split('/')[1]}: ` +
        c.evidence.map((e) => `[${e.label}](${links.evidence(e.path)})`).join(', ')
  const triageLink = (id: string) => `[${id}](${links.triage(id)})`
  const failing = (outcome: Outcome) => cases.filter((c) => c.outcome === outcome)

  const lines: string[] = ['# Campanha de QA', '']
  const commit = round.commit === undefined ? '' : ` Commit: ${round.commit.slice(0, 8)}.`
  lines.push(
    isRoundApproved(round) ? 'Nenhum erro novo.' : '**A rodada pede atenção.**',
    '',
    [...coverage(round), `Início: ${round.startedAt}.`].join(' ') + commit,
    '',
  )
  const unchecked = routesWithoutCheck(round)
  if (unchecked.length > 0) {
    const count = unchecked.length === 1 ? '1 tela' : `${unchecked.length} telas`
    lines.push(`**${count} sem verificação**: ${unchecked.map(safe).join(', ')}.`, '')
  }
  if (cases.length === 0 && round.problems.length === 0) {
    lines.push('Nenhum teste rodou: ainda não há teste nesta seleção.', '')
  }
  if (round.partial) {
    lines.push('Rodada com filtro extra: "não rodou" pode ser célula que tem teste.', '')
  }

  if (round.problems.length > 0) {
    lines.push('## Falhas fora dos testes', '', ...round.problems.map((p) => `- ${safe(p)}`), '')
  }

  lines.push(...journeyTables(round), ...routeTable(round))

  const failures = [
    { outcome: 'new', title: 'Erros novos' },
    { outcome: 'unstable', title: 'Instáveis: falharam e passaram na segunda tentativa' },
  ] as const
  for (const { outcome, title } of failures) {
    const found = failing(outcome)
    if (found.length === 0) continue
    lines.push(`## ${title}`, '')
    for (const c of found) {
      lines.push(`- **${placeOf(c)}**: ${safe(c.title)} (\`${c.location}\`)`)
      lines.push(...c.errors.map((e) => `  - ${safe(e)}`), `  - Evidência: ${evidenceOf(c)}`)
    }
    lines.push('')
  }

  const known = unique(cases.flatMap((c) => c.known))
  if (known.length > 0) {
    lines.push('## Erros conhecidos', '')
    lines.push(
      ...table(
        ['Registro', 'Gravidade', 'Erro', 'Onde', 'Evidência'],
        known.map((id) => {
          const where = cases.filter((c) => c.known.includes(id))
          return [
            triageLink(id),
            round.triage[id]?.severity ?? '—',
            safe(round.triage[id]?.title ?? ''),
            where.map(placeOf).join('<br>'),
            where.map(evidenceOf).join('<br>'),
          ]
        }),
      ),
    )
  }

  const fixed = cases.filter((c) => c.fixed.length > 0)
  if (fixed.length > 0) {
    lines.push('## Corrigidos: tire a marca de falha esperada e feche o registro', '')
    lines.push(
      ...fixed.map(
        (c) => `- ${c.fixed.map(triageLink).join(', ')}: ${placeOf(c)}, \`${c.location}\``,
      ),
      '',
    )
  }

  const unseen = cases.filter((c) => c.unseen.length > 0)
  if (unseen.length > 0) {
    lines.push('## Citados que não apareceram: confira se foram corrigidos', '')
    lines.push(
      ...unseen.map(
        (c) => `- ${c.unseen.map(triageLink).join(', ')}: ${placeOf(c)}, \`${c.location}\``,
      ),
      '',
    )
  }

  const reasons = failing('not-applicable')
  if (reasons.length > 0) {
    lines.push('## Não se aplica', '')
    lines.push(...reasons.map((c) => `- ${placeOf(c)}: ${safe(c.reason ?? '')}`), '')
  }

  if (cases.length > 0) {
    lines.push('## Casos rodados', '')
    lines.push(
      ...table(
        ['Onde', 'Caso', 'Resultado', 'Duração'],
        cases.map((c) => [
          placeOf(c),
          safe(c.title),
          OUTCOME_LABEL[c.outcome],
          `${c.seconds.toFixed(1)} s`,
        ]),
      ),
    )
  }
  return lines.join('\n')
}
