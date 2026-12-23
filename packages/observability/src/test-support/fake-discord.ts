import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'

/**
 * O Discord de mentira: um servidor HTTP que guarda os bytes que chegaram.
 *
 * `answers` responde uma tentativa por vez, e a ultima vale para as seguintes.
 */

export type FakeAnswer =
  | { readonly status: number; readonly headers?: Record<string, string> }
  /** Aceita a conexao e nunca responde. */
  | 'hangs'

export type FakeDiscord = {
  readonly webhookUrl: string
  /** Tudo o que chegou: caminho e corpo, crus. */
  readonly requests: readonly { readonly url: string; readonly body: string }[]
  /** So o texto que apareceria no canal. */
  texts(): readonly string[]
  answerWith(...answers: readonly FakeAnswer[]): void
  waitForRequests(count: number): Promise<void>
  close(): Promise<void>
}

/** O pedaco secreto da URL: nenhum log pode ter isto. */
export const FAKE_WEBHOOK_TOKEN = 'token-secreto-do-webhook'

export async function createFakeDiscord(...initial: readonly FakeAnswer[]): Promise<FakeDiscord> {
  const requests: { url: string; body: string }[] = []
  const delivered: string[] = []
  let answers: FakeAnswer[] = initial.length === 0 ? [{ status: 200 }] : [...initial]

  const server = createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8')
      requests.push({ url: request.url ?? '', body })
      const answer = (answers.length > 1 ? answers.shift() : answers[0]) ?? { status: 200 }
      if (answer === 'hangs') return
      if (answer.status < 300) delivered.push((JSON.parse(body) as { content: string }).content)
      response.writeHead(answer.status, answer.headers).end('{}')
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo

  return {
    webhookUrl: `http://127.0.0.1:${port}/api/webhooks/1/${FAKE_WEBHOOK_TOKEN}`,
    requests,
    texts: () => delivered,
    answerWith: (...next) => {
      answers = [...next]
    },
    waitForRequests: async (count) => {
      const deadline = Date.now() + 5_000
      while (requests.length < count) {
        if (Date.now() > deadline) throw new Error(`chegaram ${requests.length} de ${count}`)
        await new Promise((resolve) => setTimeout(resolve, 10))
      }
    },
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections()
        server.close(() => resolve())
      }),
  }
}
