import { motivoDoErro } from '@na-regua/contracts'
import type { EnvioDeEmail } from './envio-de-email.js'
import nodemailer from 'nodemailer'

/**
 * E-mail por SMTP — NR-014.
 *
 * ## Por que SMTP, e nao o SDK de um provedor
 *
 * O provedor ainda nao foi escolhido, e escolher um SDK agora amarraria o
 * codigo a essa escolha antes de ela existir. SES, Resend, Mailgun, Postmark,
 * Brevo e ate o Gmail falam SMTP: com ele, decidir vira preencher cinco
 * variaveis, e trocar de provedor depois nao toca em nenhuma linha daqui.
 *
 * O compose local ja sobe o Mailpit no perfil `full` (porta 1025) — com
 * `EMAIL_PROVIDER=smtp` e `SMTP_HOST=localhost`, o e-mail de redefinir senha
 * aparece na interface dele em vez de sumir no log.
 *
 * ## Falha de envio NAO derruba o pedido
 *
 * Quem chama e `requestPasswordReset`, que responde a mesma coisa com ou sem
 * conta (RF-120). Deixar a excecao subir faria o endpoint responder 500 quando
 * o e-mail existe e 200 quando nao existe — e aa diferenca de resposta e
 * exatamente o que aquela regra existe para esconder. Entao a falha vira log
 * de aviso, com o motivo, e o token gravado simplesmente expira sozinho.
 *
 * Quem PRECISA saber da falha usa `enviarOuFalhar` (NR-259): o aviso de
 * chamado contava "0 falhas" com o Gmail recusando a senha nos tres envios,
 * porque `send` engolia o erro antes de ele chegar ao `allSettled`.
 */

export type ConfiguracaoSmtp = {
  readonly host: string
  readonly port: number
  readonly secure: boolean
  readonly from: string
  readonly user?: string | undefined
  readonly password?: string | undefined
}

export function criarEmailSmtp(config: ConfiguracaoSmtp): EnvioDeEmail {
  const transporte = nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.secure,
    /*
     * Limites curtos — achado do QA. O padrao do nodemailer espera ate 2 min
     * para conectar: com a porta bloqueada no servidor, o pedido de nova
     * senha e o teste do Super Admin ficavam pendurados em vez de mostrar o
     * motivo ("connect ETIMEDOUT").
     */
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
    /*
     * Sem `auth` quando nao ha usuario: servidor de teste (Mailpit) e relay
     * interno costumam aceitar sem autenticacao, e mandar `{ user: undefined }`
     * faz o nodemailer tentar autenticar assim mesmo e falhar.
     */
    ...(config.user === undefined
      ? {}
      : { auth: { user: config.user, pass: config.password ?? '' } }),
  })

  const enviar: EnvioDeEmail['send'] = async (mensagem) => {
    const envio = await transporte.sendMail({
      from: config.from,
      to: mensagem.to,
      subject: mensagem.subject,
      text: mensagem.text,
    })
    /*
     * O ACEITE do servidor tambem vai para o log — NR-250. Sem ele, o envio
     * que deu certo e o que nunca aconteceu eram o mesmo silencio, e "nao
     * chegou" nao dava para separar de "caiu no spam". Contagens e a
     * resposta SMTP ("250 2.0.0 OK ..."), nunca os enderecos: mesmo motivo
     * do aviso de falha abaixo.
     */
    console.info(
      JSON.stringify({
        level: 30,
        msg: 'e-mail entregue ao servidor SMTP',
        assunto: mensagem.subject,
        aceitos: envio.accepted.length,
        recusados: envio.rejected.length,
        resposta: envio.response,
      }),
    )
  }

  /*
   * O DESTINATARIO nao entra no log. Ver o comentario do adapter de log: o
   * corpo carrega o link de redefinicao, e aqui basta saber que o envio falhou
   * e por que — o endereco nao ajuda a diagnosticar e vaza quem pediu para
   * trocar a senha.
   */
  const registrarFalha = (assunto: string, erro: unknown): void => {
    console.warn(
      JSON.stringify({
        level: 40,
        msg: 'envio de e-mail falhou',
        assunto,
        motivo: motivoDoErro(erro),
      }),
    )
  }

  return {
    mode: 'smtp',

    /*
     * O teste NAO engole a falha — achado do QA. O motivo volta para o Super
     * Admin ("535 Username and Password not accepted", "connect ETIMEDOUT"):
     * e o que diz se o problema e a senha de app, a porta ou o remetente.
     */
    test: async (destino) => {
      try {
        await transporte.sendMail({
          from: config.from,
          to: destino,
          subject: 'Teste de e-mail do EiBuddy',
          text: [
            'Este é um e-mail de teste do EiBuddy.',
            '',
            'Se ele chegou, a redefinição de senha e os avisos de Parceiro também chegam.',
          ].join('\n'),
        })
        return { ok: true }
      } catch (erro) {
        return { ok: false, reason: motivoDoErro(erro) }
      }
    },

    /*
     * So abre a conexao e entra: e o que o deploy pergunta depois de gravar a
     * senha. A de producao foi revogada pelo Google e ninguem soube por
     * semanas, porque so se descobria tentando mandar um e-mail.
     */
    conferir: async () => {
      try {
        await transporte.verify()
        return { ok: true }
      } catch (erro) {
        return { ok: false, reason: motivoDoErro(erro) }
      }
    },

    send: async (mensagem) => {
      try {
        await enviar(mensagem)
      } catch (erro) {
        registrarFalha(mensagem.subject, erro)
      }
    },

    enviarOuFalhar: async (mensagem) => {
      try {
        await enviar(mensagem)
      } catch (erro) {
        registrarFalha(mensagem.subject, erro)
        throw erro
      }
    },
  }
}
