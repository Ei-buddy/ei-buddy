import { currentRelease } from './error-capture'
import { routeModelOf } from './route-model'
import { trackUsage } from './usage-events'
import { abrirChamado, listarChamados } from './suporte-api'

/**
 * "Avisar o suporte", da tela de erro — spec 014, NR-404.
 *
 * E um chamado comum, pelo caminho que ja existe. Leva o codigo do erro, a rota
 * MODELO e a versao, e mais nada: o endereco, a mensagem do erro e o que estava
 * na tela tem dado de cliente (FR-015).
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

async function bodyOf(code: string): Promise<string> {
  return [
    'Uma tela do site deu erro. Aviso enviado pelo botão "Avisar o suporte".',
    '',
    `Código do erro: ${code}`,
    `Tela: ${routeModelOf(location.pathname) ?? 'não identificada'}`,
    `Versão: ${(await currentRelease()) ?? 'não informada'}`,
  ].join('\n')
}

async function findOpened(code: string): Promise<ReportOutcome | undefined> {
  const answer = await listarChamados()
  if (!answer.ok) return undefined
  const ticket = answer.dados.chamados.find(({ assunto }) => assunto === subjectOf(code))
  return ticket && { status: 'sent', protocol: ticket.protocolo }
}

async function send(code: string): Promise<ReportOutcome> {
  if (unconfirmed.has(code)) {
    const opened = await findOpened(code)
    if (opened !== undefined) return opened
  }

  const answer = await abrirChamado({
    assunto: subjectOf(code),
    categoria: 'tecnico',
    descricao: await bodyOf(code),
    anexo: null,
  })
  if (answer.ok) return { status: 'sent', protocol: answer.dados.protocolo }
  if (answer.status === 401) return { status: 'signed-out' }
  if (answer.status === 403) return { status: 'refused', reason: answer.erro }
  return { status: 'not-sent' }
}

const giveUp = (): Promise<ReportOutcome> =>
  new Promise((resolve) => setTimeout(() => resolve({ status: 'not-sent' }), ANSWER_TIMEOUT_MS))

/** Abre o chamado deste erro, uma vez so. Nunca lanca. */
export function reportScreen(code: string): Promise<ReportOutcome> {
  const known = reports.get(code)
  if (known !== undefined) return known

  const report = Promise.race([send(code), giveUp()])
    .catch((): ReportOutcome => ({ status: 'not-sent' }))
    .then((outcome) => {
      if (outcome.status === 'sent') {
        trackUsage('error_ticket_opened')
        return outcome
      }
      reports.delete(code)
      unconfirmed.add(code)
      return outcome
    })
  reports.set(code, report)
  return report
}
