import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { renderReport, type Round } from './report'
import { triageLink } from './triage'

/**
 * Escreve o relatorio no resumo do GitHub. Roda depois do envio do artefato, porque
 * la os links so funcionam com o endereco dele.
 */
const { GITHUB_STEP_SUMMARY, ARTIFACT_URL } = process.env
const file = join(__dirname, 'output/report/round.json')

function summary(): string {
  if (!existsSync(file)) return '# Campanha de QA\n\nA rodada parou antes de gerar o relatório.\n'
  const round = JSON.parse(readFileSync(file, 'utf8')) as Round
  const markdown = renderReport(round, {
    evidence: () => ARTIFACT_URL ?? '',
    triage: (id) => triageLink(id, __dirname),
  })
  if (!ARTIFACT_URL) return markdown
  return `${markdown}\n[Baixar gravações, capturas e este relatório](${ARTIFACT_URL}), guardados por 7 dias.\n`
}

if (!GITHUB_STEP_SUMMARY) throw new Error('Só roda no GitHub Actions: falta GITHUB_STEP_SUMMARY.')
appendFileSync(GITHUB_STEP_SUMMARY, summary())
