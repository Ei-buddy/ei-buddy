/**
 * O que o resto do sistema enxerga do envio de erros — spec 014, NR-301.
 *
 * Nada aqui fala em Sentry: quem reporta um erro diz ONDE ele aconteceu, em ids
 * e nomes que sao nossos, e nunca o que a pessoa digitou. Site e app (NR-303)
 * usam as mesmas chaves.
 */

export type ErrorContext = {
  /** Rota MODELO (`/customers/:id`), nunca a URL pedida. */
  readonly route?: string | undefined
  readonly method?: string | undefined
  readonly queue?: string | undefined
  /** Ferramenta do Buddy. No aceite, a da proposta: `create_sale`. */
  readonly tool?: string | undefined
  readonly attempt?: number | undefined
  readonly maxAttempts?: number | undefined
  /** A venda ou a mensagem do job: o mesmo `ref` que sai no log. */
  readonly jobRef?: string | undefined
  readonly requestId?: string | undefined
  readonly companyId?: string | undefined
  readonly userId?: string | undefined
  /** `fatal` = o processo vai encerrar por causa deste erro. */
  readonly level?: 'error' | 'fatal' | undefined
}

export interface ErrorReporter {
  /** Nunca lanca e nunca espera a rede: a resposta nao depende disto (FR-007). */
  report(error: unknown, context?: ErrorContext): void
  /** Espera o que esta na fila sair, ate o teto. So para antes de encerrar. */
  flush(timeoutMs: number): Promise<void>
}

/** O destino falso: sem chave, tudo sobe com ele (RNF-070). */
export const noopErrorReporter: ErrorReporter = {
  report: () => undefined,
  flush: async () => undefined,
}
