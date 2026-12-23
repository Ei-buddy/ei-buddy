import { Money } from '@na-regua/money'
import {
  modelThatAnswers,
  type ChamadaRecebida,
  type EtapaRoteirizada,
  type ModeloDoAgente,
} from './mock-model.js'

/**
 * Modelo dublê para conversa livre — NR-420, spec 015 FR-006.
 *
 * O `roteiroDoModelo` responde a uma lista fixa e acaba. Este reconhece um
 * conjunto pequeno de frases, chama a ferramenta de verdade e escreve a resposta
 * a partir do que ela devolveu. O que ele não reconhece recebe a lista do que
 * ele entende. Não mede a inteligência do Buddy: serve para exercitar o caminho.
 */

export type PhrasebookEntry = {
  readonly example: string
  readonly explanation: string
}

/** O que mostrar a quem conversa: um exemplo por assunto. */
export const PHRASEBOOK: readonly PhrasebookEntry[] = [
  { example: 'quanto tenho de café?', explanation: 'estoque e preço de um produto' },
  { example: 'quanto vendi hoje?', explanation: 'as vendas do dia' },
  { example: 'quem me deve?', explanation: 'os valores a receber' },
  { example: 'contas a pagar', explanation: 'o que está em aberto' },
  {
    example: 'cadastra caneca, custo 20, vende a 49,90',
    explanation: 'propõe um produto novo',
  },
  { example: 'vende 2 café no pix', explanation: 'propõe uma venda' },
  { example: 'pode', explanation: 'aceita a proposta' },
  { example: 'não', explanation: 'cancela a proposta' },
]

/* Sem listas: cada item viraria um balão no WhatsApp. */
const HELP = `Sou o modelo dublê e só entendo frases prontas. Tente: ${PHRASEBOOK.map(
  ({ example }) => `"${example}"`,
).join(', ')}.`

const NOTHING_PENDING = 'Não há proposta esperando resposta. Peça uma venda ou um cadastro antes.'

const PAYMENT_METHODS = {
  pix: 'pix',
  dinheiro: 'cash',
  debito: 'debit',
  credito: 'credit',
} as const

export type PhrasebookOptions = {
  /**
   * Antes de cada resposta: esperar aqui é o modelo lento, e lançar é o provedor
   * fora do ar. `isAfterTool` separa a etapa que só redige, depois de a
   * ferramenta já ter rodado.
   */
  readonly beforeAnswer?: (step: { readonly isAfterTool: boolean }) => Promise<void>
}

export function createPhrasebookModel({ beforeAnswer }: PhrasebookOptions = {}): ModeloDoAgente {
  const respond = async (call: ChamadaRecebida): Promise<EtapaRoteirizada> => {
    const messages = call.prompt as readonly PromptMessage[]
    await beforeAnswer?.({ isAfterTool: messages.at(-1)?.role === 'tool' })
    return answer(call)
  }
  return modelThatAnswers(respond, 'duble/frases-prontas').modelo
}

type PromptMessage = { readonly role: string; readonly content: unknown }

function answer({ prompt, tools }: ChamadaRecebida): EtapaRoteirizada {
  const messages = prompt as readonly PromptMessage[]
  const last = messages.at(-1)
  if (last?.role === 'tool') return { texto: describeToolResult(last.content) }

  /* Cada ferramenta só é oferecida quando há a que responder. */
  const isOffered = (tool: string) => tools.some(({ name }) => name === tool)
  return understand(textOf(last), {
    canAccept: isOffered('accept_proposal'),
    canCancel: isOffered('cancel_proposal'),
    today: todayOf(messages),
  })
}

type TurnFacts = {
  readonly canAccept: boolean
  readonly canCancel: boolean
  readonly today: string | undefined
}

function understand(text: string, { canAccept, canCancel, today }: TurnFacts): EtapaRoteirizada {
  /* Da rajada, só a primeira mensagem: o resto ele não junta. */
  const phrase = withoutAccents(text.split('\n')[0] ?? '').replace(/[.!?]+$/, '')

  /* Ingênuo de propósito: "pode, mas são 3" também pede a gravação. Quem segura é
     a trava do aceite, e não a boa leitura do modelo. */
  if (/^(pode|sim|ok|isso|confirmo)\b/.test(phrase)) {
    return canAccept ? { tool: 'accept_proposal', args: {} } : { texto: NOTHING_PENDING }
  }
  if (/^(nao|cancela|deixa)\b/.test(phrase)) {
    return canCancel ? { tool: 'cancel_proposal', args: {} } : { texto: NOTHING_PENDING }
  }

  const product =
    /^cadastr[ae]r? (.+?),? custo (?:r\$ ?)?([\d.,]+?),? vend[ae] (?:a|por) (?:r\$ ?)?([\d.,]+)$/
  const [, description, cost, price] = product.exec(phrase) ?? []
  if (description !== undefined && isMoney(cost) && isMoney(price)) {
    return {
      tool: 'create_product',
      args: {
        /* Do texto original: o nome do produto fica com o acento que ela pôs. */
        description: originalSlice(text, phrase, description),
        unitOfMeasure: 'un',
        costPriceCents: toCents(cost),
        salePriceCents: toCents(price),
        stock: 0,
        minStock: 0,
      },
    }
  }

  const sale = /^vend[aei] (?:(\d{1,4}) )?(.+?),? (?:no|em|por) (pix|dinheiro|debito|credito)$/
  const [, quantity, soldProduct, method] = sale.exec(phrase) ?? []
  if (soldProduct !== undefined && method !== undefined) {
    return {
      tool: 'create_sale',
      args: {
        items: [{ productId: soldProduct, quantity: Number(quantity ?? 1) }],
        payments: [{ method: PAYMENT_METHODS[method as keyof typeof PAYMENT_METHODS] }],
      },
    }
  }

  const debtor = /^cobr[ae]r? (?:[ao] )?(.+)$/.exec(phrase)?.[1]
  if (debtor !== undefined) return { tool: 'send_charge', args: { customerId: debtor } }

  const stock = /(?:quanto (?:eu )?tenho de|quantos? .*tenho de|estoque d[eoa]) (.+)$/.exec(phrase)
  if (stock?.[1] !== undefined) return { tool: 'check_stock', args: { query: stock[1] } }

  if (/quanto (eu )?vendi hoje|vendas (de|do) (hoje|dia)/.test(phrase)) {
    return { tool: 'list_sales', args: today === undefined ? {} : { from: today, to: today } }
  }
  if (/quem (me )?(esta )?dev|a receber/.test(phrase)) return { tool: 'list_receivables', args: {} }
  if (/contas? a pagar|quanto (eu )?devo/.test(phrase)) return { tool: 'list_payables', args: {} }

  return { texto: HELP }
}

type ToolResult = {
  readonly status?: string
  readonly fatos?: readonly string[]
  readonly mensagem?: string
  readonly procurado?: string
  readonly faltando?: readonly string[]
  readonly opcoes?: readonly { readonly rotulo: string; readonly detalhe?: string }[]
  readonly [field: string]: unknown
}

function describeToolResult(content: unknown): string {
  const part = (content as readonly { toolName?: string; output?: { value?: unknown } }[]).at(-1)
  const result = part?.output?.value
  if (typeof result !== 'object' || result === null) {
    return 'A consulta falhou. Veja o terminal do chat local.'
  }
  return describe(part?.toolName ?? '', result as ToolResult)
}

function describe(tool: string, result: ToolResult): string {
  const facts = (result.fatos ?? []).join('; ')
  switch (result.status) {
    case 'proposta':
      return `Entendi assim: ${facts}. Posso?`
    case 'gravado':
      return `Pronto: ${facts}.`
    case 'cancelada':
      return 'Certo, não gravei nada.'
    case 'expirada':
      return 'Essa proposta venceu, e nada foi gravado. Peça de novo.'
    case 'nao_encontrado':
      return `Não achei "${result.procurado ?? ''}" na loja.`
    case 'varios':
      return `Achei mais de um. Qual deles? ${(result.opcoes ?? []).map(describeOption).join('; ')}.`
    case 'faltando':
      return `Faltou dizer: ${(result.faltando ?? []).join(', ')}.`
    case 'ok':
      return describeQuery(tool, result)
    default:
      return result.mensagem ?? 'Não consegui fazer isso com essa frase.'
  }
}

function describeOption({ rotulo, detalhe }: { rotulo: string; detalhe?: string }): string {
  return detalhe === undefined ? rotulo : `${rotulo} (${detalhe})`
}

function describeQuery(tool: string, result: ToolResult): string {
  const field = (name: string) => String(result[name] ?? '')
  switch (tool) {
    case 'check_stock':
      return `${field('produto')}: ${field('quantidade')} no estoque, a ${field('preco')}.`
    case 'list_sales':
      return result['vendas'] === 0
        ? 'Nenhuma venda hoje.'
        : `Vendas de hoje: ${field('vendas')}, no total de ${field('bruto')}.`
    case 'list_receivables':
      return `A receber em aberto: ${field('totalEmAberto')}.`
    default:
      return `A pagar em aberto: ${field('totalEmAberto')}.`
  }
}

function textOf(message: PromptMessage | undefined): string {
  const content = message?.content
  if (typeof content === 'string') return content.trim()
  if (!Array.isArray(content)) return ''
  return (content as readonly { type?: string; text?: string }[])
    .flatMap((part) => (part.type === 'text' && part.text !== undefined ? [part.text] : []))
    .join('\n')
    .trim()
}

/** O Buddy conta o dia ao modelo na instrução; aqui o dublê o lê de lá. */
function todayOf(messages: readonly PromptMessage[]): string | undefined {
  const system = messages.filter(({ role }) => role === 'system').map(textOf)
  return /Hoje é (\d{4}-\d{2}-\d{2})/.exec(system.join('\n'))?.[1]
}

function withoutAccents(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim()
}

/** `withoutAccents` conserva o comprimento de texto já composto, e o índice vale nos dois. */
function originalSlice(text: string, phrase: string, part: string): string {
  const composed = text.normalize('NFC').trim()
  const start = phrase.indexOf(part)
  return composed.slice(start, start + part.length)
}

function isMoney(text: string | undefined): text is string {
  return text !== undefined && /^\d{1,6}([.,]\d{1,2})?$/.test(text)
}

function toCents(text: string): number {
  return Number(Money.parse(text).cents)
}
