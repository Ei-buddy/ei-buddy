import { existsSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'

export const TRIAGE_FOLDER = 'docs/processo/triagem'

const fileOf = (id: string): string => join(__dirname, '..', TRIAGE_FOLDER, `${id}.md`)

/** Falha esperada sem registro e erro escondido: o numero tem de existir. */
export function assertTriageExists(id: string): void {
  if (/^TRI-\d{3}$/u.test(id) && existsSync(fileOf(id))) return
  throw new Error(`${id} não existe em ${TRIAGE_FOLDER}. Registre o erro antes de citá-lo.`)
}

/** No GitHub, o endereco do arquivo naquele commit; na maquina, o caminho ate ele. */
export function triageLink(id: string, from: string): string {
  const { GITHUB_SERVER_URL, GITHUB_REPOSITORY, GITHUB_SHA } = process.env
  return GITHUB_REPOSITORY && GITHUB_SHA
    ? `${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}/blob/${GITHUB_SHA}/${TRIAGE_FOLDER}/${id}.md`
    : relative(from, fileOf(id)).replaceAll('\\', '/')
}

/** O titulo e a gravidade do registro, para o relatorio dizer do que se trata. */
export function readTriage(id: string): { title: string; severity: string } {
  const text = existsSync(fileOf(id)) ? readFileSync(fileOf(id), 'utf8') : ''
  return {
    title: /^# TRI-\d+ — (.+)$/mu.exec(text)?.[1]?.trim() ?? '',
    severity: /^- Gravidade: (S[1-4])/mu.exec(text)?.[1] ?? '—',
  }
}
