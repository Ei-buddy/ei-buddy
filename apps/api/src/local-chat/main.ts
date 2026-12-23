import { join } from 'node:path'
import { motivoDoErro } from '@na-regua/contracts'
import { checkEnvironment, LocalChatError, readOptions } from './settings.js'
import type { LocalChat } from './start-local-chat.js'

/**
 * Conversa com o Buddy no navegador, sem a Meta — NR-420.
 *
 *   pnpm chat:local
 *   pnpm chat:local --modelo=real
 *   pnpm chat:local --porta=4021
 */

function announce(chat: LocalChat, requestedReal: boolean): void {
  const isDouble = chat.model === 'double'
  if (isDouble && requestedReal) {
    console.log('Falta OPENAI_API_KEY no .env: usando o modelo dublê, sem custo.')
  }
  if (!isDouble) console.log('Modelo REAL: cada mensagem é cobrada na conta da OpenAI.')
  console.log(`\nChat local do Buddy: ${chat.url}`)
  console.log('Ctrl+C encerra.\n')
}

try {
  const options = readOptions(process.argv.slice(2))
  checkEnvironment(process.env)
  console.log('Subindo o chat local do Buddy…')
  /* A api inteira leva segundos para carregar: o que falta se diz antes. */
  const { startLocalChat } = await import('./start-local-chat.js')
  const chat = await startLocalChat({
    ...options,
    /* `.dev` fica fora do git, como as identidades locais. */
    shopsFile: join(process.cwd(), '.dev', 'lojas-do-chat-local.json'),
  })
  announce(chat, options.model === 'real')

  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => {
      void chat.stop().finally(() => process.exit(0))
    })
  }
} catch (error) {
  const message =
    error instanceof LocalChatError
      ? error.message
      : `O chat local não subiu, e não era esperado: ${motivoDoErro(error)}`
  console.error(`\n${message}\n`)
  process.exit(1)
}
