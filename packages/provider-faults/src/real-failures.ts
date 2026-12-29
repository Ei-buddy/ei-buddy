import { createServer, type AddressInfo, type Socket } from 'node:net'
import { setTimeout as sleep } from 'node:timers/promises'
import { criarEmailSmtp, type EnvioDeEmail } from '@na-regua/email'

/**
 * Como o provedor falha — NR-422.
 *
 * O erro nao e escrito a mao: a chamada vai para o adapter VERDADEIRO com a rede
 * quebrada. Assim o tipo do erro, a mensagem e o prazo maximo sao os dele, e
 * continuam sendo quando ele mudar. Nada sai da maquina: o `fetch` e trocado.
 */

export const IN_TIME = Symbol('in-time')

export type RealFailure<T> = {
  down(afterProcessing: boolean): Promise<T>
  /** `IN_TIME` quando a demora cabe no prazo do adapter. */
  slow(delayMs: number): Promise<T | typeof IN_TIME>
}

/** O mesmo formato do `fetch` do Node: `TypeError` com a causa do sistema. */
function connectionError(afterProcessing: boolean): TypeError {
  const [code, message] = afterProcessing
    ? ['ECONNRESET', 'read ECONNRESET']
    : ['ECONNREFUSED', 'connect ECONNREFUSED 127.0.0.1:443']
  return new TypeError('fetch failed', { cause: Object.assign(new Error(message), { code }) })
}

export function httpFailure<T>(
  callReal: (fetch: typeof globalThis.fetch) => Promise<T>,
): RealFailure<T> {
  return {
    down: (afterProcessing) => callReal(() => Promise.reject(connectionError(afterProcessing))),

    slow: async (delayMs) => {
      const answered = new AbortController()
      const gaveUp = new AbortController()
      const real = callReal(
        (_url, init) =>
          new Promise((_resolve, reject) => {
            for (const signal of [init?.signal, answered.signal]) {
              signal?.addEventListener('abort', () => reject(signal.reason as Error))
            }
          }),
      )
      const inTime = sleep(delayMs, IN_TIME, { signal: gaveUp.signal })
      /* A que perder a corrida rejeita sem ninguem esperando por ela. */
      real.catch(() => undefined)
      inTime.catch(() => undefined)
      try {
        return await Promise.race([inTime, real])
      } finally {
        answered.abort()
        gaveUp.abort()
      }
    },
  }
}

/** Ninguem escuta aqui: a conexao e recusada pelo sistema operacional. */
const CLOSED_PORT = 1

/**
 * `greetingTimeout` do adapter SMTP. Repetido porque, ao contrario do `fetch`, o
 * envio de verdade nao pode ser largado no meio: ele registraria no log uma
 * falha que nao houve. O teste confere que o prazo continua este.
 */
export const SMTP_GREETING_TIMEOUT_MS = 10_000

export function smtpFailure<T>(callReal: (email: EnvioDeEmail) => Promise<T>): RealFailure<T> {
  return {
    down: (afterProcessing) =>
      afterProcessing
        ? withSmtpServer((socket) => socket.destroy(), callReal)
        : callReal(smtpAt(CLOSED_PORT)),

    slow: (delayMs) =>
      delayMs < SMTP_GREETING_TIMEOUT_MS
        ? sleep(delayMs, IN_TIME)
        : withSmtpServer(() => undefined, callReal),
  }
}

const smtpAt = (port: number): EnvioDeEmail =>
  criarEmailSmtp({
    host: '127.0.0.1',
    port,
    secure: false,
    from: 'EiBuddy <teste@eibuddy.invalid>',
  })

async function withSmtpServer<T>(
  onConnection: (socket: Socket) => void,
  callReal: (email: EnvioDeEmail) => Promise<T>,
): Promise<T> {
  const sockets = new Set<Socket>()
  const server = createServer((socket) => {
    sockets.add(socket)
    /* Quem desiste derruba a conexao, e `error` sem ouvinte derruba o processo. */
    socket.on('error', () => undefined)
    onConnection(socket)
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  try {
    return await callReal(smtpAt((server.address() as AddressInfo).port))
  } finally {
    for (const socket of sockets) socket.destroy()
    server.close()
  }
}
