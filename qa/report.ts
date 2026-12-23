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
  /** Sem celula, o teste aparece em "Fora da matriz". */
  cell?: { journey: JourneyId; condition: ConditionId }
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

function cellText(round: Round, cases: CaseResult[]): string {
  const outcome = MOST_URGENT_FIRST.find((o) => cases.some((c) => c.outcome === o))
  /* Se a rodada nem comecou, nao se sabe o que tem teste. */
  const isUncertain = round.partial || round.problems.length > 0
  if (outcome === undefined) return isUncertain ? 'não rodou' : 'não coberta'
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

const placeOf = (c: CaseResult): string =>
  c.cell === undefined
    ? `Fora da matriz (${SCREENS[c.screen]})`
    : `${JOURNEYS[c.cell.journey]}, ${CONDITIONS[c.cell.condition].toLowerCase()} (${SCREENS[c.screen]})`

export function renderReport(round: Round, links: Links): string {
  const { cases, journeys, screens } = round
  /* A pasta vai no texto: no resumo do GitHub todo link leva ao mesmo arquivo zip. */
  const evidenceOf = (c: CaseResult) =>
    c.evidence.length === 0
      ? '—'
      : `${c.evidence[0]?.path.split('/')[1]}: ` +
        c.evidence.map((e) => `[${e.label}](${links.evidence(e.path)})`).join(', ')
  const triageLink = (id: string) => `[${id}](${links.triage(id)})`
  const failing = (outcome: Outcome) => cases.filter((c) => c.outcome === outcome)

  const lines: string[] = ['# Campanha de QA', '']
  const cells = journeys.length * screens.length * idsOf(CONDITIONS).length
  const covered = new Set(
    cases
      .filter((c) => c.cell !== undefined && c.outcome !== 'not-run')
      .map((c) => `${c.cell?.journey}/${c.cell?.condition}/${c.screen}`),
  ).size
  lines.push(
    isRoundApproved(round) ? 'Nenhum erro novo.' : '**A rodada pede atenção.**',
    '',
    `${covered} de ${cells} células com resultado. Início: ${round.startedAt}.` +
      (round.commit === undefined ? '' : ` Commit: ${round.commit.slice(0, 8)}.`),
    '',
  )
  if (cases.length === 0 && round.problems.length === 0) {
    lines.push('Nenhum teste rodou: ainda não há teste nesta seleção.', '')
  }
  if (round.partial) {
    lines.push('Rodada com filtro extra: "não rodou" pode ser célula que tem teste.', '')
  }

  if (round.problems.length > 0) {
    lines.push('## Falhas fora dos testes', '', ...round.problems.map((p) => `- ${safe(p)}`), '')
  }

  for (const screen of screens) {
    lines.push(`## ${SCREENS[screen]}`, '')
    lines.push(
      ...table(
        ['Jornada', ...idsOf(CONDITIONS).map((id) => CONDITIONS[id])],
        journeys.map((journey) => [
          JOURNEYS[journey],
          ...idsOf(CONDITIONS).map((condition) =>
            cellText(
              round,
              cases.filter(
                (c) =>
                  c.screen === screen &&
                  c.cell?.journey === journey &&
                  c.cell.condition === condition,
              ),
            ),
          ),
        ]),
      ),
    )
  }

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
