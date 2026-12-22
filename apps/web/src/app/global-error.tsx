'use client'

import ScreenErrorActions, { type ActionButton } from '@/components/erros/ScreenErrorActions'
import { useScreenError } from '@/components/erros/use-screen-error'
import { isPanelPath } from '@/lib/route-model'

/**
 * O layout raiz nao existe aqui: nem as fontes, nem o tema. `globals.css` falta
 * quando a pagina ja chega quebrada, e sobra quando ela quebra aberta — por isso
 * nada usa `.btn` nem conta com a cor herdada. Segue o claro ou escuro do aparelho.
 */
const STYLES = `
:root { color-scheme: light dark; --fundo: #ffffff; --letra: #131734; --acao: #1e2a78; }
@media (prefers-color-scheme: dark) {
  :root { --fundo: #0e1330; --letra: #eef0fb; --acao: #3f51c4; }
}
html body {
  margin: 0; min-height: 100vh; padding: 40px 20px; box-sizing: border-box;
  display: grid; place-content: center;
  background: var(--fundo); color: var(--letra); text-align: center;
  font: 16px/1.6 system-ui, 'Segoe UI', sans-serif;
}
main h1 { margin: 0 0 12px; font-size: 28px; line-height: 1.2; color: inherit; }
main p { margin: 0 0 12px; }
main a { color: inherit; }
main button { font: inherit; color: inherit; background: none; border: 0; cursor: pointer; min-height: 44px; }
main .botao { padding: 10px 22px; border: 1px solid currentColor; border-radius: 999px; font-weight: 600; }
main .principal { background: var(--acao); border-color: transparent; color: #ffffff; }
main code { overflow-wrap: anywhere; user-select: all; }
:focus-visible { outline: 2px solid currentColor; outline-offset: 3px; }
`

const PlainButton: ActionButton = ({ variant, ...rest }) => (
  <button type="button" {...rest} className={variant === 'primary' ? 'botao principal' : 'botao'} />
)

/** O layout raiz quebrou, e com ele tudo o que as outras telas de erro usam — NR-404. */
export default function GlobalError({ error }: { error: unknown }) {
  const { code, titleRef } = useScreenError(error)

  return (
    <html lang="pt-BR">
      <body>
        <title>Algo deu errado</title>
        <style>{STYLES}</style>
        <main>
          <h1 ref={titleRef} tabIndex={-1}>
            Algo deu errado do nosso lado
          </h1>
          <p>Não foi nada que você fez. Tente de novo em instantes.</p>
          {/* Recarrega: o `retry` do Next so redesenha, e o layout que quebrou viria
              igual. */}
          <ScreenErrorActions
            key={code}
            code={code}
            onRetry={() => window.location.reload()}
            ActionButton={PlainButton}
            isSignedOutLikely={
              typeof window !== 'undefined' && !isPanelPath(window.location.pathname)
            }
          />
        </main>
      </body>
    </html>
  )
}
