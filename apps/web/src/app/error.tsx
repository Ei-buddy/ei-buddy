'use client'

import { usePathname } from 'next/navigation'
import PaginaDeErro from '@/components/erros/PaginaDeErro'
import ScreenErrorActions, { type ActionButton } from '@/components/erros/ScreenErrorActions'
import { useScreenError } from '@/components/erros/use-screen-error'
import { isPanelPath } from '@/lib/route-model'

const SiteButton: ActionButton = ({ variant, ...rest }) => (
  <button
    type="button"
    {...rest}
    className={variant === 'primary' ? 'btn btnPrimary' : 'btn btnGhost'}
  />
)

/** Um erro que ninguem tratou, fora do painel — NR-308. */
export default function Erro({ error, retry }: { error: unknown; retry: () => void }) {
  const { code, titleRef } = useScreenError(error)
  const pathname = usePathname()

  return (
    <PaginaDeErro
      titulo="Algo deu errado do nosso lado"
      texto="Não foi nada que você fez. Tente de novo em instantes."
      titleRef={titleRef}
    >
      <ScreenErrorActions
        key={code}
        code={code}
        onRetry={() => retry()}
        ActionButton={SiteButton}
        isSignedOutLikely={!isPanelPath(pathname)}
      />
    </PaginaDeErro>
  )
}
