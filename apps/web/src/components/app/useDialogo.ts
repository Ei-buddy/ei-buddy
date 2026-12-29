import { useEffect, useRef, useState, type RefObject } from 'react'

/**
 * O comportamento comum dos dialogos: foco no painel ao ABRIR, Tab circula so
 * por dentro, Esc fecha, a pagina de tras nao rola e, ao FECHAR, o foco volta
 * para onde estava.
 *
 * ## Por que o efeito roda uma vez so
 *
 * Cada dialogo tinha o proprio efeito, refeito sempre que `onCancelar` mudava
 * — e o pai passa uma funcao nova a cada render. Quando o dialogo tem um campo
 * cujo valor mora no PAI (o motivo do estorno da compra e da venda), cada
 * tecla redesenhava o pai, o efeito rodava de novo e devolvia o foco ao
 * painel: era preciso clicar no campo a cada letra — o "digitar um caractere
 * por vez" do QA.
 *
 * Agora o efeito monta na abertura e desmonta no fechamento; o Esc le a funcao
 * e o "esta processando" da hora por ref.
 */
/**
 * Os dialogos abertos, do mais antigo ao de cima. O cadastro rapido de
 * fornecedor abre POR CIMA da nova conta a pagar (achado do QA, NR-207): sem a
 * pilha, um Esc fechava as duas janelas, e fechar a de cima liberava a rolagem
 * da pagina com a de baixo ainda aberta.
 */
const pilha: symbol[] = []

const FOCAVEIS =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]'

/** Num grupo de opcoes, o Tab para so na marcada. */
const foraDoTab = (el: HTMLElement): boolean =>
  el instanceof HTMLInputElement &&
  el.type === 'radio' &&
  !el.checked &&
  el.name !== '' &&
  (el.form ?? document).querySelector(
    `input[type="radio"][name="${CSS.escape(el.name)}"]:checked`,
  ) !== null

/**
 * O Tab da volta dentro do painel — TRI-091.
 *
 * Sem isto o foco seguia para os botoes da pagina de tras, cobertos: quem usa
 * teclado acionava o que nao via. `aria-modal` avisa o leitor de tela, mas nao
 * prende o foco.
 */
export function prenderFoco(painel: HTMLElement, e: { shiftKey: boolean; preventDefault(): void }) {
  const itens = [...painel.querySelectorAll<HTMLElement>(FOCAVEIS)].filter(
    (el) => el.tabIndex >= 0 && el.checkVisibility({ visibilityProperty: true }) && !foraDoTab(el),
  )
  const primeiro = itens[0]
  const ultimo = itens.at(-1)
  if (primeiro === undefined || ultimo === undefined) {
    e.preventDefault()
    painel.focus()
    return
  }

  const atual = document.activeElement
  const dentro = atual !== null && atual !== painel && painel.contains(atual)
  if (e.shiftKey ? !dentro || atual === primeiro : atual === ultimo || !painel.contains(atual)) {
    e.preventDefault()
    ;(e.shiftKey ? ultimo : primeiro).focus()
  }
}

export function useDialogo(
  painel: RefObject<HTMLElement | null>,
  onFechar: () => void,
  /** Enquanto processa, o Esc nao fecha — o pedido ja foi para o servidor. */
  ocupado = false,
): void {
  const fecharRef = useRef(onFechar)
  const ocupadoRef = useRef(ocupado)
  /* Lido ao desenhar, e nao no efeito: la um campo com `autoFocus` ja levou o foco. */
  const [quemAbriu] = useState(() =>
    typeof document === 'undefined' ? null : document.activeElement,
  )

  useEffect(() => {
    fecharRef.current = onFechar
    ocupadoRef.current = ocupado
  })

  useEffect(() => {
    const eu = Symbol('dialogo')
    pilha.push(eu)
    const aoTeclar = (e: KeyboardEvent) => {
      /* So o dialogo de cima responde ao teclado. */
      if (pilha[pilha.length - 1] !== eu) return
      if (e.key === 'Tab' && painel.current !== null) return prenderFoco(painel.current, e)
      if (e.key !== 'Escape') return
      /* Um campo de dentro ja usou o Esc (a busca de cliente fechando a
         propria lista, NR-217) e o marcou com `preventDefault`. Parar a
         propagacao nao bastaria: no App Router o React escuta no proprio
         `document`, o mesmo no deste ouvinte. */
      if (e.defaultPrevented) return
      if (!ocupadoRef.current) fecharRef.current()
    }
    document.addEventListener('keydown', aoTeclar)
    document.body.style.overflow = 'hidden'
    /* Campo com `autoFocus` dentro do dialogo fica com o foco; o painel so o
       recebe quando nada dentro dele o tem. */
    if (!painel.current?.contains(document.activeElement)) painel.current?.focus()
    return () => {
      document.removeEventListener('keydown', aoTeclar)
      const i = pilha.indexOf(eu)
      if (i >= 0) pilha.splice(i, 1)
      if (pilha.length === 0) document.body.style.overflow = ''
      /* So quando ninguem ficou com o foco: quem fecha pode ja ter escolhido o proximo
         campo. O botao que abriu pode ter saido da tela junto. */
      if (document.activeElement === document.body && quemAbriu instanceof HTMLElement) {
        quemAbriu.focus({ preventScroll: true })
      }
    }
  }, [painel, quemAbriu])
}
