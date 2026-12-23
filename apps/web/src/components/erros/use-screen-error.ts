import { usePathname } from 'next/navigation'
import { useEffect, useMemo, useRef, type RefObject } from 'react'
import { useTrackOnOpen } from '@/components/uso/use-track-on-open'
import { captureScreenError } from '@/lib/error-capture'

/**
 * O que toda tela de erro faz: captura, guarda o codigo e leva o foco ao titulo —
 * NR-404. Sem o foco, o leitor de tela continua calado no botao que sumiu.
 */
export function useScreenError(error: unknown): {
  readonly code: string
  readonly titleRef: RefObject<HTMLHeadingElement | null>
} {
  const pathname = usePathname()
  const titleRef = useRef<HTMLHeadingElement>(null)
  /* So o erro refaz o codigo: o que foi lancado sem ser objeto ganharia outro a
     cada desenho. */
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const code = useMemo(() => captureScreenError(error, pathname), [error])

  useTrackOnOpen('error_screen_viewed', code)

  useEffect(() => {
    console.error(error)
  }, [error])

  useEffect(() => {
    titleRef.current?.focus()
  }, [code])

  return { code, titleRef }
}
