import { expect, type ConsoleMessage, type Page } from '@playwright/test'

/**
 * O que a tela escreve de errado no console — FR-011 da spec 015: `console.error`,
 * erro de script nao tratado e pedido que voltou com erro.
 */

/** Como o `FINDING_MARK`: o relatorio mostra so a primeira linha. */
export const CONSOLE_MARK = '[console]'

/** Erro do React traz a pilha inteira: basta o bastante para reconhecer. */
const MESSAGE_LIMIT = 200

const RESOURCE_FAILURE = 'Failed to load resource'

export type ConsoleWatch = { messages: Set<string> }

const shortened = (text: string): string => (text.split('\n')[0] ?? '').slice(0, MESSAGE_LIMIT)

/** O navegador nao diz no texto qual pedido falhou: o endereco vai junto. */
function described(message: ConsoleMessage): string {
  const text = shortened(message.text())
  const { url } = message.location()
  if (!text.startsWith(RESOURCE_FAILURE) || url === '') return text
  return `${text} (${new URL(url).pathname})`
}

/**
 * Comece a olhar antes do `goto`. `expectedDocumentStatus` e para a tela de "nao
 * encontrada": so o 404 da propria pagina e perdoado.
 */
export function watchConsole(
  page: Page,
  { expectedDocumentStatus }: { expectedDocumentStatus?: number | undefined } = {},
): ConsoleWatch {
  const messages = new Set<string>()
  const expectedFailures = new Set<string>()
  page.on('response', (response) => {
    const isDocument =
      response.request().isNavigationRequest() && response.frame() === page.mainFrame()
    if (isDocument && response.status() === expectedDocumentStatus) {
      expectedFailures.add(response.url())
    }
  })
  page.on('console', (message) => {
    if (message.type() !== 'error') return
    const isExpected =
      message.text().startsWith(RESOURCE_FAILURE) && expectedFailures.has(message.location().url)
    if (!isExpected) messages.add(described(message))
  })
  page.on('pageerror', (error) => messages.add(shortened(error.message)))
  return { messages }
}

export const consoleFindings = ({ messages }: ConsoleWatch, screen: string): string[] =>
  [...messages].map((m) => `${screen} · ${m}`)

/** Um erro por mensagem, como na acessibilidade: o conhecido nao esconde o novo. */
export function checkConsole(watch: ConsoleWatch, screen: string): void {
  for (const finding of consoleFindings(watch, screen)) {
    expect.soft([finding], `${CONSOLE_MARK} ${finding}`).toEqual([])
  }
}
