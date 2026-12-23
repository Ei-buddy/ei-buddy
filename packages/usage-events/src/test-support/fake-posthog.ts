import { createServer, type IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'
import { gunzipSync } from 'node:zlib'

/**
 * O PostHog de mentira, so para teste: um servidor HTTP que guarda TUDO o que
 * chega pela rede, para o teste varrer o que saiu de verdade.
 */

export const FAKE_PROJECT_KEY = 'phc_chave0de0mentira0para0teste'

export type SentUsageEvent = {
  readonly event: string
  readonly distinct_id: string
  readonly uuid: string
  readonly timestamp: string
  readonly options: Record<string, unknown>
  readonly properties: Record<string, unknown>
}

type FakePostHogOptions = {
  /** O que responder. `hang` = aceita a conexao e nunca responde. */
  readonly answer?: number | 'hang'
  /** Fixa quando quem envia ja subiu apontando para ela. Por padrao, uma livre. */
  readonly port?: number
}

/** O que e sorteado a cada pedido: uuid, hora, tamanho e porta. */
const GENERATED =
  /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|\d{4}-\d\d-\d\dT[\d:.]+Z|"content-length":"\d+"|127\.0\.0\.1:\d+/g

async function bodyOf(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = []
  for await (const chunk of request) chunks.push(chunk as Buffer)
  const raw = Buffer.concat(chunks)
  return (request.headers['content-encoding'] === 'gzip' ? gunzipSync(raw) : raw).toString('utf8')
}

export async function startFakePostHog({ answer = 200, port = 0 }: FakePostHogOptions = {}) {
  const requests: string[] = []
  const events: SentUsageEvent[] = []

  const server = createServer((request, response) => {
    void bodyOf(request).then((body) => {
      requests.push(`${request.method} ${request.url}\n${JSON.stringify(request.headers)}\n${body}`)
      if (answer === 'hang') return

      const { batch = [] } = JSON.parse(body) as { batch?: SentUsageEvent[] }
      if (answer === 200) events.push(...batch)
      response.writeHead(answer, { 'content-type': 'application/json' })
      response.end(
        JSON.stringify({
          results: Object.fromEntries(batch.map(({ uuid }) => [uuid, { result: 'ok' }])),
        }),
      )
    })
  })
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve))

  return {
    host: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    /** Os eventos aceitos, como o PostHog os guardaria. */
    events,
    /** Cada pedido inteiro: endereco, cabecalhos e corpo descomprimido. */
    requests,
    /** Tudo o que saiu, sem o sorteado: um uuid pode conter "7919" sem ser um valor. */
    sentText: () => requests.join('\n').replace(GENERATED, ''),
    stop: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections()
        server.close(() => resolve())
      }),
  }
}

export type FakePostHog = Awaited<ReturnType<typeof startFakePostHog>>
