/**
 * Adapter de e-mail — NR-014, NR-262.
 *
 * SMTP de verdade, ou so o log enquanto o servidor nao tem SMTP. Morava dentro
 * de `apps/api`; virou pacote quando o worker passou a avisar o lojista da
 * mensalidade, porque um app nao importa o outro.
 */
export { criarEmailEmLog } from './email-em-log.js'
export { criarEmailSmtp, type ConfiguracaoSmtp } from './email-smtp.js'
export type { EnvioDeEmail, MensagemDeEmail } from './envio-de-email.js'
export { criarEnvioDeEmail, type AmbienteDoEmail } from './criar-envio.js'
