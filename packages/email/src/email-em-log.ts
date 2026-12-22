import type { EnvioDeEmail } from './envio-de-email.js'

const SEM_SMTP =
  'O servidor está sem SMTP configurado (modo "só log"): nenhum e-mail sai. ' +
  'No deploy, falta o secret SMTP_PASSWORD (senha de app do Gmail) no ambiente.'

/**
 * E-mail FALSO: escreve no log em vez de enviar — NR-014.
 *
 * O provedor de e-mail ainda nao foi escolhido (SES, Resend, SMTP). Ate la, o
 * desenvolvimento precisa ver o link de redefinir senha, e o log e onde ele
 * aparece. Quando o provedor chegar, e so trocar esta porta na composicao.
 *
 * Em PRODUCAO o corpo nao vai para o log: ele carrega o link, e link de
 * redefinicao em log e senha trocavel lida por quem tiver acesso aos logs. Fica
 * so o aviso de que nada foi enviado.
 */
export function criarEmailEmLog(producao: boolean): EnvioDeEmail {
  const send: EnvioDeEmail['send'] = async (mensagem) => {
    if (producao) {
      console.warn(
        `[email] provedor de e-mail nao configurado: "${mensagem.subject}" NAO foi enviado.`,
      )
      return
    }
    console.info(`[email] para ${mensagem.to} — ${mensagem.subject}\n${mensagem.text}\n[/email]`)
  }

  return {
    mode: 'log',

    /* O teste diz o que falta, em vez de fingir que enviou — achado do QA. */
    test: async () => ({
      ok: false,
      reason: SEM_SMTP,
    }),

    conferir: async () => ({ ok: false, reason: SEM_SMTP }),

    send,

    /*
     * Em producao, so-log e "nao saiu": quem conta falhas (o aviso de chamado)
     * tem que contar esta tambem. Fora de producao o log E o envio.
     */
    enviarOuFalhar: async (mensagem) => {
      await send(mensagem)
      if (producao) throw new Error('Servidor sem SMTP configurado: o e-mail não saiu.')
    },
  }
}
