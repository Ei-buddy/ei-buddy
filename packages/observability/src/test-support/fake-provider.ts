import { createServer, type RequestListener } from 'node:http'
import type { AddressInfo } from 'node:net'

/** Um provedor de mentira, por HTTP de verdade: e a rede que se quer medir. */
export type FakeProvider = {
  readonly url: string
  /** Para `providerHosts`: o endereco local passa por este provedor. */
  readonly host: string
  close(): Promise<void>
}

export async function createFakeProvider(answer: RequestListener): Promise<FakeProvider> {
  const server = createServer(answer)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const host = `127.0.0.1:${(server.address() as AddressInfo).port}`
  return {
    url: `http://${host}`,
    host,
    close: async () => {
      server.closeAllConnections()
      await new Promise((resolve) => server.close(resolve))
    },
  }
}
