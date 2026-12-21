import type { EmailSender, EmailTester } from '@na-regua/core'

/**
 * O envio de e-mail da api: o `send` da porta de `core`, o teste do Super
 * Admin e um envio que NAO engole a falha — NR-259.
 *
 * `send` nunca lanca: a troca de senha responde igual com ou sem conta
 * (RF-120), e um 500 so quando o e-mail existe contaria quem tem conta.
 * `enviarOuFalhar` lanca, para quem precisa contar o que nao saiu — o aviso de
 * chamado novo, que dizia "0 falhas" com o Gmail recusando a senha.
 */
export type EnvioDeEmail = EmailSender &
  EmailTester & {
    readonly enviarOuFalhar: EmailSender['send']
  }
