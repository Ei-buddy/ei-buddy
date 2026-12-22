# email

Adapter de envio de e-mail: SMTP, ou só o log enquanto não há servidor.

**Estado:** 🟢 em uso pela `api` (nova senha, Parceiro, chamado) e pelo `worker`
(avisos da mensalidade) · `NR-014`, `NR-259`, `NR-262`

## Responsabilidade

Entregar uma mensagem de texto a um servidor SMTP e registrar o desfecho no log,
sem o endereço e sem o corpo.

**O que não faz:** decidir quem recebe, quando ou com que texto. Isso é de `core`.

## Fronteiras

|                       |                                                                              |
| --------------------- | ---------------------------------------------------------------------------- |
| **Implementa**        | `EmailSender` e `EmailTester`, declaradas por [`core`](../core/README.md)    |
| **Depende de**        | `contracts`                                                                  |
| **Proibido importar** | `core`, `db`, `domain` — regra `adapter-nao-importa-core`                    |
| **Quem depende**      | a raiz de composição de `api` e `worker`                                     |

Morava em `apps/api`. Virou pacote quando o worker passou a mandar e-mail: um app
não importa o outro.

## Dois jeitos de enviar

| Função           | Quando o servidor recusa                     | Quem usa                                                 |
| ---------------- | -------------------------------------------- | -------------------------------------------------------- |
| `send`           | registra no log e **não** lança              | nova senha: um erro contaria quem tem conta (RF-120)     |
| `enviarOuFalhar` | registra no log e **lança** para quem chamou | chamado novo e mensalidade: só conta como enviado o que saiu |

Em produção sem SMTP, `enviarOuFalhar` também lança: "só no log" é "não saiu".

## Variáveis de ambiente

`EMAIL_PROVIDER` (`log` | `smtp`), `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`,
`SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM` — as mesmas nos dois processos
(`emailEnvShape`, em [`packages/env`](../env/README.md)).
