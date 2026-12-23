import { readFileSync } from 'node:fs'
import type { AxeResults } from 'axe-core'
import { expect, type Page } from '@playwright/test'

/**
 * Acessibilidade de uma tela pronta — FR-010 da spec 015: contraste, rotulo, foco
 * do teclado e rolagem lateral. Vale igual nos dois tamanhos.
 */
const AXE = readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8')

const KIND_BY_RULE: Record<string, string> = {
  'color-contrast': 'contraste',
  label: 'rótulo',
  'select-name': 'rótulo',
  'button-name': 'rótulo',
  'link-name': 'rótulo',
  'input-button-name': 'rótulo',
  'image-alt': 'rótulo',
  'aria-command-name': 'rótulo',
  'aria-input-field-name': 'rótulo',
  'aria-toggle-field-name': 'rótulo',
  tabindex: 'ordem do foco',
}

/** O relatorio mostra so esta linha: o resto da mensagem repete o achado. */
export const FINDING_MARK = '[acessibilidade]'

/** Acima disto a tela e longa demais para percorrer inteira a cada celula. */
const MAX_TABS = 100

/**
 * Data e hora do navegador tem partes por dentro (dia, mes, ano, calendario): o
 * Tab anda entre elas sem sair do campo. Mais paradas que isto e campo preso.
 */
const PARTS_OF_DATE_FIELDS = 8

async function axeFindings(page: Page): Promise<string[]> {
  await page.evaluate(AXE)
  const { violations } = await page.evaluate(() =>
    (
      window as unknown as { axe: { run: (d: Document, o: object) => Promise<AxeResults> } }
    ).axe.run(document, {
      runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'],
      rules: { tabindex: { enabled: true } },
    }),
  )
  return violations.flatMap(({ id, help, nodes }) =>
    nodes.map(({ target, any }) => {
      const detail = id === 'color-contrast' ? (any[0]?.message ?? help) : help
      return `${KIND_BY_RULE[id] ?? id} · ${target.join(' ')} · ${detail}`
    }),
  )
}

/** Quem passa da borda direita, para o registro dizer o culpado e nao so o sintoma. */
const overflowFindings = (page: Page): Promise<string[]> =>
  page.evaluate(() => {
    const root = document.documentElement
    const extra = root.scrollWidth - root.clientWidth
    if (extra <= 1) return []
    const isCut = (e: Element | null): boolean =>
      e !== null &&
      e !== root &&
      e !== document.body &&
      (getComputedStyle(e).overflowX !== 'visible' || isCut(e.parentElement))
    const widest = [...document.body.querySelectorAll('*')]
      .filter((e) => !isCut(e.parentElement))
      .map((e) => ({ e, right: e.getBoundingClientRect().right + window.scrollX }))
      .filter(({ right }) => right > root.clientWidth + 1)
      .sort((a, b) => b.right - a.right)[0]?.e
    const name = widest
      ? `${widest.tagName.toLowerCase()} "${(widest.textContent ?? '').trim().slice(0, 40)}"`
      : 'elemento não identificado'
    return [`rolagem lateral · ${name} · passa ${extra}px da largura`]
  })

/**
 * Guarda a aparencia de tudo sem foco, para comparar depois. O foco pode aparecer
 * no proprio elemento, em um pseudo-elemento, no rotulo ao lado ou no cartao em volta.
 */
const rememberUnfocusedLook = (page: Page): Promise<void> =>
  page.evaluate(async () => {
    type Memory = {
      start: Element | null
      look: (e: Element) => string
      unfocused: Map<Element, string>
      seen: Set<Element>
      previous: Element | null
      stays: number
    }
    const style = (e: Element | null, pseudo?: string): string => {
      if (e === null) return ''
      const s = getComputedStyle(e, pseudo)
      const isOutlined =
        s.outlineStyle !== 'none' &&
        parseFloat(s.outlineWidth) > 0 &&
        !/^(transparent|rgba\(.*, 0\))$/u.test(s.outlineColor)
      return [
        isOutlined ? `${s.outlineStyle} ${s.outlineWidth} ${s.outlineColor}` : 'sem contorno',
        s.boxShadow,
        s.borderColor,
        s.borderWidth,
        s.backgroundColor,
        s.color,
        s.textDecorationLine,
      ].join('|')
    }
    const look = (e: Element) =>
      [
        style(e),
        style(e, '::before'),
        style(e, '::after'),
        style(e.previousElementSibling),
        style(e.nextElementSibling),
        style(e.parentElement),
        style(e.parentElement?.parentElement ?? null),
      ].join('/')
    const start = document.activeElement
    if (start instanceof HTMLElement) start.blur()
    /* Lida na mesma tarefa do blur, a transicao (mesmo a minima, do movimento
       reduzido) ainda mostra o campo com foco: espera um quadro ser pintado. */
    await new Promise((next) => requestAnimationFrame(() => requestAnimationFrame(next)))
    const focusable = document.querySelectorAll(
      'a[href], button, input, select, textarea, summary, [tabindex], [contenteditable]',
    )
    const memory: Memory = {
      start,
      look,
      unfocused: new Map([...focusable].map((e) => [e, look(e)])),
      seen: new Set(),
      previous: null,
      stays: 0,
    }
    Object.assign(window, { qaFocus: memory })
  })

/** Olha quem recebeu o foco depois de um Tab. */
const inspectFocused = (
  page: Page,
): Promise<{
  state: 'document' | 'repeated' | 'moved'
  problem: string | null
  /** O bloco escondido que recebeu o foco: um menu fechado tem dezenas de links. */
  hidden?: string
}> =>
  page.evaluate(async (partsOfDateFields) => {
    const memory = (
      window as unknown as {
        qaFocus: {
          look: (e: Element) => string
          unfocused: Map<Element, string>
          seen: Set<Element>
          previous: Element | null
          stays: number
        }
      }
    ).qaFocus
    const e = document.activeElement
    if (e === null || e === document.body || e === document.documentElement) {
      memory.previous = null
      return { state: 'document', problem: null }
    }
    const label = (e.getAttribute('aria-label') ?? e.textContent ?? '').trim().slice(0, 40)
    const field = e.getAttribute('name') ?? e.getAttribute('type') ?? e.id
    const name = `${e.tagName.toLowerCase()} "${label || field}"`
    const hasParts = e.matches(
      'input:is([type="date"], [type="time"], [type="datetime-local"], [type="month"], [type="week"])',
    )
    memory.stays = memory.previous === e ? memory.stays + 1 : 0
    if (hasParts && memory.stays > 0 && memory.stays < partsOfDateFields) {
      return { state: 'moved', problem: null }
    }
    if (memory.seen.has(e)) {
      /* Ficar preso em um dialogo e o certo; fora dele, prende quem usa teclado. */
      const isStuck = memory.previous === e && e.closest('dialog, [role="dialog"]') === null
      return {
        state: 'repeated',
        problem: isStuck && e.tagName !== 'IFRAME' ? `foco · ${name} · prende o teclado` : null,
      }
    }
    memory.seen.add(e)
    memory.previous = e

    const before = memory.unfocused.get(e)
    /* O contorno pode entrar com transicao: espera um pouco antes de reprovar. */
    const limit = performance.now() + 400
    while (before !== undefined && memory.look(e) === before && performance.now() < limit) {
      await new Promise((next) => setTimeout(next, 30))
    }
    const isOut = (candidate: Element) => {
      const box = candidate.getBoundingClientRect()
      return box.right <= 0 || box.bottom <= 0 || box.left >= innerWidth || box.top >= innerHeight
    }
    if (isOut(e)) {
      let block = e
      while (block.parentElement !== null && isOut(block.parentElement)) block = block.parentElement
      const title = block.getAttribute('aria-label') ?? block.textContent ?? ''
      const hidden = `${block.tagName.toLowerCase()} "${title.trim().slice(0, 40)}"`
      return { state: 'moved', problem: null, hidden }
    }
    if (before !== undefined && memory.look(e) === before) {
      return { state: 'moved', problem: `foco · ${name} · não mostra que está com o foco` }
    }
    return { state: 'moved', problem: null }
  }, PARTS_OF_DATE_FIELDS)

/** Percorre a tela com Tab, como quem nao usa mouse, e devolve o foco aonde estava. */
async function focusFindings(page: Page): Promise<string[]> {
  await rememberUnfocusedLook(page)
  const findings: string[] = []
  const hiddenBlocks = new Map<string, number>()
  let turns = 0
  for (let i = 0; i < MAX_TABS && turns < 2; i++) {
    await page.keyboard.press('Tab')
    const { state, problem, hidden } = await inspectFocused(page)
    if (problem !== null) findings.push(problem)
    if (hidden !== undefined) hiddenBlocks.set(hidden, (hiddenBlocks.get(hidden) ?? 0) + 1)
    if (state === 'repeated') break
    /* O Tab pode comecar no meio da tela: da mais uma volta para ver o comeco. */
    if (state === 'document') turns++
  }
  await page.evaluate(() => {
    const { start } = (window as unknown as { qaFocus: { start: Element | null } }).qaFocus
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    if (start instanceof HTMLElement) start.focus()
  })
  const outside = [...hiddenBlocks].map(
    ([block, count]) => `foco · ${block} · vai para fora da tela (${count} paradas do Tab)`,
  )
  return [...findings, ...outside]
}

/**
 * Os problemas da tela, um por item. `screen` e o nome que aparece no relatorio e
 * no trecho citado em `known`, entao nao o mude sem necessidade.
 */
export async function accessibilityFindings(page: Page, screen: string): Promise<string[]> {
  /* Esqueleto de carregamento nao e a tela. */
  await expect(page.getByRole('status', { name: 'Carregando' })).toHaveCount(0)
  const findings = [
    ...(await axeFindings(page)),
    ...(await overflowFindings(page)),
    ...(await focusFindings(page)),
  ]
  return [...new Set(findings)].map((f) => `${screen} · ${f}`)
}

/**
 * Confere a tela sem parar a jornada: cada problema e um erro proprio, para um
 * conhecido nao esconder um novo. Chame com a tela pronta e antes do proximo
 * clique, porque o Tab passa por todos os campos.
 */
export async function checkAccessibility(page: Page, screen: string): Promise<void> {
  for (const finding of await accessibilityFindings(page, screen)) {
    expect.soft([finding], `${FINDING_MARK} ${finding}`).toEqual([])
  }
}
