import { Socket } from 'node:net'

/**
 * Nenhum teste deste pacote alcança a internet, nem por engano — NR-317.
 *
 * No socket, e não no `fetch`: qualquer cliente HTTP passa por aqui, inclusive o
 * que o Mastra ou o AI SDK venham a usar.
 */
Socket.prototype.connect = function blockedConnect(): never {
  throw Object.assign(new Error('Rede bloqueada nos testes de packages/agent.'), {
    code: 'ENETUNREACH',
  })
}

delete process.env.OPENAI_API_KEY
