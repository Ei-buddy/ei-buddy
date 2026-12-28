/** De onde o resumo de segunda-feira sai, e para onde ele vai — spec 014, NR-406. */

/** `to` nao entra no periodo. */
export type Interval = { readonly from: Date; readonly to: Date }

/** A fonte nao respondeu, ou nada foi medido no periodo. Nunca e o mesmo que zero. */
export type NoData = { readonly status: 'no_data'; readonly reason: 'unavailable' | 'empty' }

export type WeekIncidents = {
  readonly status: 'ok'
  readonly newErrors: number
  readonly discardedJobs: readonly { readonly queue: string; readonly count: number }[]
  /** Em quantas horas do periodo havia alguem contando. */
  readonly watchedHours: number
}

export type WeekResponseTimes = {
  readonly status: 'ok'
  readonly times: readonly {
    readonly kind: string
    /** Rota modelo (`POST /sales`), ou o tipo de resposta do Buddy. */
    readonly name: string
    readonly count: number
    /** Teto da faixa em que o p95 caiu. `Infinity` = acima da ultima. */
    readonly p95Ms: number
    readonly target?: { readonly p95Ms: number }
  }[]
  /** Em quantas horas do periodo houve alguma medida. */
  readonly measuredHours: number
}

export interface WeeklyDigestSources {
  incidents(period: Interval): Promise<WeekIncidents | NoData>
  responseTimes(period: Interval): Promise<WeekResponseTimes | NoData>
}

/** O canal do time. Nunca lanca. */
export interface TeamMessenger {
  send(
    text: string,
  ): Promise<
    { readonly status: 'delivered' } | { readonly status: 'failed'; readonly reason: string }
  >
}

/**
 * Quem lembra que o resumo de uma semana ja saiu. Vale entre processos.
 *
 * A reserva EXPIRA sozinha: quem morreu no meio do envio nao pode calar o resumo
 * para sempre.
 */
export interface WeeklyDigestLog {
  wasSent(week: string): Promise<boolean>
  /** Atomica: de dois ao mesmo tempo, um so recebe `reserved`. */
  reserve(week: string): Promise<'reserved' | 'already_sent' | 'in_progress'>
  confirm(week: string): Promise<void>
  release(week: string): Promise<void>
}
