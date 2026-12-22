import { z } from 'zod'
import { opcionalNaoVazia } from './base.js'

/**
 * Envio de erros ao Sentry — spec 014, ADR-0018. O mesmo na api e no worker.
 *
 * Tudo opcional, e nada aqui derruba o boot (FR-007): sem chave, ou com uma que
 * nao serve, o processo sobe com o destino falso e o log diz por que. Por isso o
 * formato da chave e conferido por `sentryOffReason`, e nao neste schema.
 */
export const observabilityEnvShape = {
  SENTRY_DSN: opcionalNaoVazia,

  /**
   * Em qual ambiente ESTE servidor esta. Nao e o `NODE_ENV`: a VM de dev roda
   * com `NODE_ENV=production`, e os erros dela nao podem se misturar aos de
   * producao. Quem grava e o deploy.
   *
   * Valor desconhecido vira `production`, que e onde o portao da politica de
   * privacidade vale: na duvida, o envio fica desligado.
   */
  SENTRY_ENVIRONMENT: opcionalNaoVazia
    .pipe(z.enum(['development', 'test', 'dev', 'staging', 'production']).optional())
    .catch('production'),

  /**
   * Quantas requisicoes viram traco no Sentry, de 0 a 1 — NR-407. Vazia = 0.1, que
   * cabe na cota. Valor que nao serve desliga o traco e avisa no log, sem derrubar.
   */
  SENTRY_TRACES_SAMPLE_RATE: opcionalNaoVazia,

  /**
   * Para onde vao os alertas imediatos do time — NR-405. O endereco E o segredo:
   * quem o tem publica no canal. O formato e conferido por `discordOffReason`,
   * que tambem nao derruba o boot.
   */
  DISCORD_ALERTS_WEBHOOK_URL: opcionalNaoVazia,

  /** So para o alerta ter link: o `eibuddy` de `https://eibuddy.sentry.io`. */
  SENTRY_ORG_SLUG: opcionalNaoVazia,

  /** O commit que gerou a imagem. O compose repassa a mesma tag dela. */
  DEPLOY_TAG: opcionalNaoVazia,
}

/** Sem `SENTRY_ENVIRONMENT`, vale o `NODE_ENV` — e `production` e o mais restrito. */
export function sentryEnvironment(env: {
  readonly NODE_ENV: string
  readonly SENTRY_ENVIRONMENT?: string | undefined
}): string {
  return env.SENTRY_ENVIRONMENT ?? env.NODE_ENV
}
