import { z } from 'zod'
import { opcionalNaoVazia } from './base.js'

/**
 * Numero inteiro positivo, ou ausente.
 *
 * O `preprocess` existe por causa da STRING VAZIA: `.env` escreve
 * `SMTP_PORT=` para dizer "nao configurado", e `z.coerce.number()` converte
 * `''` em `0` — que reprova em `.positive()` e derruba a api na subida, com
 * uma mensagem sobre um numero que ninguem escreveu.
 */
export const numeroPositivoOpcional = z.preprocess((v) => {
  if (v === undefined || v === '') return undefined
  return v
}, z.coerce.number().int().positive().optional())

/** Dias inteiros, com ZERO valido, ou ausente: "nenhum dia" e uma escolha. */
export const diasOuZeroOpcional = z.preprocess(
  (v) => (v === undefined || v === '' ? undefined : v),
  z.coerce.number().int().min(0).optional(),
)

/**
 * Onde a web mora — vai no link do e-mail de redefinir senha (NR-014).
 *
 * Da configuracao, e nunca do `Host` da requisicao: com o cabecalho de quem
 * pediu, um atacante faria a vitima receber um e-mail legitimo com link para
 * o dominio dele, e o token iria junto no clique.
 */
export const webUrlSchema = z
  .string()
  .url('WEB_URL precisa ser uma URL valida, ex.: http://localhost:3000')
  .default('http://localhost:3000')

/** As variaveis do envio de e-mail — as mesmas na api e no worker (NR-262). */
export const emailEnvShape = {
  /**
   * Como o e-mail sai — NR-014.
   *
   * `log` escreve no console (e em producao nem isso: o corpo carrega o link
   * de redefinir senha, e link em log e senha trocavel por quem le log).
   * `smtp` envia de verdade.
   *
   * SMTP e nao um SDK de provedor de proposito: SES, Resend, Mailgun, Postmark
   * e ate o Gmail falam SMTP. Escolher um SDK amarraria a escolha do provedor
   * ao codigo, e essa escolha ainda nao foi feita — com SMTP ela vira cinco
   * variaveis, e trocar de provedor depois nao mexe em nada aqui.
   */
  EMAIL_PROVIDER: z.enum(['log', 'smtp']).default('log'),
  SMTP_HOST: opcionalNaoVazia,
  SMTP_PORT: numeroPositivoOpcional,
  SMTP_USER: opcionalNaoVazia,
  SMTP_PASSWORD: opcionalNaoVazia,
  /**
   * O remetente, no formato que o servidor aceita — `EiBuddy <nao-responda@...>`
   * ou so o endereco.
   *
   * Obrigatorio junto com o resto: servidor nenhum aceita mensagem sem
   * remetente, e descobrir isso em producao seria descobrir pelo e-mail que
   * nao chegou.
   */
  SMTP_FROM: opcionalNaoVazia,
  /**
   * TLS na conexao (porta 465). Na 587 o padrao e STARTTLS, que o cliente
   * negocia sozinho — por isso o default e falso.
   */
  SMTP_SECURE: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
}
