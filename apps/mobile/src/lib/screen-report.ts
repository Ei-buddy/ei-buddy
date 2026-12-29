import { RELEASE, type ScreenFailure } from './error-capture'
import { abrirChamado, listarChamados } from './suporte-api'
import { trackUsage } from './usage-events'

/**
 * "Avisar o suporte", da tela de erro — spec 014, NR-404. O par de
 * `screen-report.ts` do site.
 *
 * E um chamado comum, pelo caminho que ja existe. Leva o codigo do erro, a rota
 * MODELO e a versao, e mais nada: a mensagem do erro e o que estava na tela tem
 * dado de cliente (FR-015).
 */

export type ReportOutcome =
  | { readonly status: 'sent'; readonly protocol: string }
  /** Sem internet, api fora do ar ou demora: tentar de novo pode resolver. */
  | { readonly status: 'not-sent' }
  /** Ninguem entrou na conta, ou a sessao venceu. */
  | { readonly status: 'signed-out' }
  /** A pessoa entrou, mas nao pode abrir chamado. O motivo e o da api. */
  | { readonly status: 'refused'; readonly reason: string }

const ANSWER_TIMEOUT_MS = 15_000

/** O aviso de cada codigo, para dois toques nao virarem dois chamados. */
const reports = new Map<string, Promise<ReportOutcome>>()
/** Codigos cujo envio falhou: o chamado pode ter sido aberto sem a resposta chegar. */
const unconfirmed = new Set<string>()

const subjectOf = (code: string): string => `Erro na tela, código ${code}`

const bodyOf = ({ code, screen }: ScreenFailure): string =>
  [
    'Uma tela do aplicativo deu erro. Aviso enviado pelo botão "Avisar o suporte".',
    '',
    `Código do erro: ${code}`,
    `Tela: ${screen ?? 'não identificada'}`,
    `Versão: ${RELEASE ?? 'não informada'}`,
  ].join('\n')

async function findOpened(code: string): Promise<ReportOutcome | undefined> {
  const answer = await listarChamados()
  if (!answer.ok) return undefined
  const ticket = answer.dados.chamados.find(({ assunto }) => assunto === subjectOf(code))
  return ticket && { status: 'sent', protocol: ticket.protocolo }
}

async function send(failure: ScreenFailure): Promise<ReportOutcome> {
  const { code } = failure
  if (unconfirmed.has(code)) {
    const opened = await findOpened(code)
    if (opened !== undefined) return opened
  }

  const answer = await abrirChamado({
    assunto: subjectOf(code),
    categoria: 'tecnico',
    descricao: bodyOf(failure),
    anexo: null,
  })
  if (answer.ok) return { status: 'sent', protocol: answer.dados.protocolo }
  if (answer.status === 401) return { status: 'signed-out' }
  if (answer.status === 403) return { status: 'refused', reason: answer.message }
  return { status: 'not-sent' }
}

const giveUp = (): Promise<ReportOutcome> =>
  new Promise((resolve) => setTimeout(() => resolve({ status: 'not-sent' }), ANSWER_TIMEOUT_MS))

/** Abre o chamado deste erro, uma vez so. Nunca lanca. */
export function reportScreen(failure: ScreenFailure): Promise<ReportOutcome> {
  const { code } = failure
  const known = reports.get(code)
  if (known !== undefined) return known

  const report = Promise.race([send(failure), giveUp()])
    .catch((): ReportOutcome => ({ status: 'not-sent' }))
    .then((outcome) => {
      if (outcome.status === 'sent') {
        trackUsage('error_ticket_opened', failure.screen)
        return outcome
      }
      reports.delete(code)
      unconfirmed.add(code)
      return outcome
    })
  reports.set(code, report)
  return report
}
