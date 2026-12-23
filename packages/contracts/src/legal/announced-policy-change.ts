/**
 * A proxima versao da Politica de Privacidade, avisada antes de valer — NR-415,
 * spec 014 FR-034.
 *
 * `null` = nenhuma mudanca anunciada, e nenhum aviso aparece. Preencher aqui liga o
 * aviso no site e no app e o quadro no topo da pagina da politica. O passo a passo
 * esta em `packages/contracts/README.md`, "Anunciar uma mudanca da politica".
 *
 * Num arquivo sem import nenhum, com entrada propria no `package.json`, pelo mesmo
 * motivo de `declared-processors.ts`: a pagina publica le este valor.
 */
export type AnnouncedPolicyChange = {
  /**
   * `AAAA-MM-DD`: o dia em que passa a valer, no fuso de Brasilia.
   *
   * E tambem o numero da versao: no dia, vira `VERSOES_LEGAIS.privacy`. Adiar a data
   * e anunciar outra versao, e quem ja viu a data antiga ve a nova.
   */
  readonly version: string
  /** O que muda, em uma frase. E o texto do aviso. */
  readonly summary: string
  /** O que muda, ponto a ponto. So a pagina publica mostra, e e para la que o link leva. */
  readonly details: readonly string[]
}

export const ANNOUNCED_POLICY_CHANGE: AnnouncedPolicyChange | null = null
