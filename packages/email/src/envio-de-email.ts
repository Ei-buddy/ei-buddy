/**
 * O envio de e-mail, para a api e o worker — NR-259, NR-262.
 *
 * Satisfaz `EmailSender` e `EmailTester` (declaradas em `core`)
 * estruturalmente: adapter nao importa `core`.
 *
 * `send` nunca lanca: a troca de senha responde igual com ou sem conta
 * (RF-120), e um 500 so quando o e-mail existe contaria quem tem conta.
 * `enviarOuFalhar` lanca, para quem precisa saber o que nao saiu — o aviso de
 * chamado novo, que dizia "0 falhas" com o Gmail recusando a senha, e o aviso
 * da mensalidade, que so pode marcar como enviado o que saiu de verdade.
 */
export type MensagemDeEmail = {
  readonly to: string
  readonly subject: string
  readonly text: string
}

export type EnvioDeEmail = {
  /** `smtp` envia de verdade; `log` so escreve no log do servidor. */
  readonly mode: 'smtp' | 'log'
  send(mensagem: MensagemDeEmail): Promise<void>
  readonly enviarOuFalhar: (mensagem: MensagemDeEmail) => Promise<void>
  test(to: string): Promise<{ ok: true } | { ok: false; reason: string }>
  /** O servidor aceita o login? Sem mandar e-mail a ninguem — NR-263. */
  conferir(): Promise<{ ok: true } | { ok: false; reason: string }>
}
