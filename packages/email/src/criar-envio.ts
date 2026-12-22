import { criarEmailEmLog } from './email-em-log.js'
import { criarEmailSmtp } from './email-smtp.js'
import type { EnvioDeEmail } from './envio-de-email.js'

/** O recorte do ambiente que decide como o e-mail sai — igual na api e no worker. */
export type AmbienteDoEmail = {
  readonly NODE_ENV: string
  readonly EMAIL_PROVIDER: 'log' | 'smtp'
  readonly SMTP_HOST?: string | undefined
  readonly SMTP_PORT?: number | undefined
  readonly SMTP_SECURE: boolean
  readonly SMTP_FROM?: string | undefined
  readonly SMTP_USER?: string | undefined
  readonly SMTP_PASSWORD?: string | undefined
}

/**
 * O envio deste processo, pelo ambiente — NR-014.
 *
 * SMTP so quando `EMAIL_PROVIDER=smtp` E ha host e remetente. Meia
 * configuracao cai no adapter de log em vez de estourar na subida: derrubar a
 * api inteira por causa do e-mail tiraria do ar cadastro, venda e financeiro.
 *
 * Mas nao cai em silencio — o aviso diz o que faltou, e o adapter de log em
 * producao repete a cada tentativa que nada foi enviado.
 */
export function criarEnvioDeEmail(env: AmbienteDoEmail): EnvioDeEmail {
  const producao = env.NODE_ENV === 'production'

  if (env.EMAIL_PROVIDER !== 'smtp') return criarEmailEmLog(producao)

  if (env.SMTP_HOST === undefined || env.SMTP_FROM === undefined) {
    console.warn(
      JSON.stringify({
        level: 40,
        msg: 'EMAIL_PROVIDER=smtp sem SMTP_HOST ou SMTP_FROM — nenhum e-mail sera enviado',
      }),
    )
    return criarEmailEmLog(producao)
  }

  return criarEmailSmtp({
    host: env.SMTP_HOST,
    /* 587 e a porta de submissao com STARTTLS, que e o caso comum. */
    port: env.SMTP_PORT ?? 587,
    secure: env.SMTP_SECURE,
    from: env.SMTP_FROM,
    user: env.SMTP_USER,
    password: env.SMTP_PASSWORD,
  })
}
