'use client'

import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Spinner } from '@/components/auth/Fields'
import { IconClose } from '@/components/Icons'
import { Button } from '@/components/ui/Button'
import Toast from '@/components/ui/Toast'
import { Field, FormGrid, Input } from '@/components/ui/UI'
import type { Perfil } from '@/lib/perfil-api'
import { entrar, escolherEmpresa, sair } from '@/lib/session-client'
import { onSessionExpired } from '@/lib/session-expired'
import { validateCredential, validateLoginPassword } from '@/lib/validation'
import styles from './dialog.module.css'
import { useDialogo } from './useDialogo'

/**
 * A sessao venceu no meio do uso: a pessoa entra AQUI, por cima da tela — TRI-014.
 *
 * Levar para `/login` jogaria fora o que so existe nesta tela: o carrinho, o cadastro
 * pela metade. Guardar isso no navegador poria dado de cliente num aparelho de balcao.
 * Entrando por cima, a tela continua como estava, e a proxima tentativa de fechar a
 * venda usa a mesma chave de idempotencia.
 */
export default function SessionExpiredDialog({ before }: { before: Perfil | null }) {
  const [expired, setExpired] = useState(false)
  const [back, setBack] = useState(false)

  useEffect(() => onSessionExpired(() => setExpired(true)), [])

  return (
    <>
      {expired ? (
        <LoginOverScreen
          before={before}
          onClose={() => setExpired(false)}
          onBack={() => {
            setExpired(false)
            setBack(true)
          }}
        />
      ) : null}
      {back ? (
        <Toast
          message="Você entrou de novo. Repita o último passo."
          onClose={() => setBack(false)}
        />
      ) : null}
    </>
  )
}

const loginOfThisScreen = (): string =>
  `/login?proximo=${encodeURIComponent(location.pathname + location.search)}`

function LoginOverScreen({
  before,
  onClose,
  onBack,
}: {
  before: Perfil | null
  onClose: () => void
  onBack: () => void
}) {
  const panel = useRef<HTMLFormElement>(null)
  const [credential, setCredential] = useState('')
  const [password, setPassword] = useState('')
  const [entering, setEntering] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useDialogo(panel, onClose, entering)

  async function submit(event: FormEvent) {
    event.preventDefault()
    const invalid = validateCredential(credential) ?? validateLoginPassword(password)
    if (invalid !== null) return setError(invalid)

    setEntering(true)
    setError(null)
    const refusal = await enterAsBefore()
    if (refusal === null) return
    setError(refusal)
    setEntering(false)
  }

  /** `null` quando deu certo, ou a frase que explica a recusa. */
  async function enterAsBefore(): Promise<string | null> {
    const entered = await entrar(credential, password)
    if (!entered.ok) return entered.message

    /* Sem o perfil de antes, a tela tambem nao carregou: nao ha o que conservar. */
    if (before === null) {
      const [only, ...others] = entered.sessao.memberships
      if (entered.sessao.activeCompanyId === null && only !== undefined && others.length === 0) {
        const chosen = await escolherEmpresa(only.companyId)
        if (!chosen.ok) return chosen.message
      }
      location.reload()
      return null
    }

    /* O que esta na tela e da outra conta. */
    if (entered.sessao.userId !== before.userId) {
      await sair()
      return 'Esta tela é de outra conta. Entre com a mesma conta de antes, ou vá para a tela de login.'
    }

    /* O acesso do Super Admin a uma loja pede motivo a cada vez: ele recomeca de la. Carga
       inteira, porque a casca ainda mostra a loja em que ele estava. */
    if (before.isImpersonating) {
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination
      location.assign('/app/plataforma/cargos')
      return null
    }

    if (
      before.activeCompanyId !== null &&
      before.activeCompanyId !== entered.sessao.activeCompanyId
    ) {
      const chosen = await escolherEmpresa(before.activeCompanyId)
      if (!chosen.ok) return chosen.message
    }

    onBack()
    return null
  }

  return (
    <div className={`${styles.root} ${styles.rootOnTop}`}>
      <button
        type="button"
        className={styles.backdrop}
        onClick={() => !entering && onClose()}
        aria-label="Fechar"
      />

      <form
        ref={panel}
        className={styles.painel}
        role="dialog"
        aria-modal="true"
        aria-labelledby="session-expired-title"
        aria-describedby="session-expired-text"
        tabIndex={-1}
        onSubmit={(event) => void submit(event)}
        noValidate
      >
        <header className={styles.cabecalho}>
          <h2 id="session-expired-title" className={styles.titulo}>
            Sua sessão venceu
          </h2>
          <button
            type="button"
            className={styles.fechar}
            onClick={onClose}
            disabled={entering}
            aria-label="Fechar"
          >
            <IconClose size={18} />
          </button>
        </header>

        <p id="session-expired-text" className={styles.descricao}>
          Entre de novo para continuar. O que está nesta tela continua aqui.
        </p>

        <FormGrid>
          <Field label="E-mail ou telefone" span={12}>
            <Input
              value={credential}
              onChange={(e) => setCredential(e.target.value)}
              autoComplete="username"
              disabled={entering}
              autoFocus
            />
          </Field>
          <Field label="Senha" span={12}>
            <Input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="current-password"
              disabled={entering}
            />
          </Field>
        </FormGrid>

        {error === null ? null : (
          <p role="alert" className={styles.erro}>
            {error}
          </p>
        )}

        <div className={styles.acoes}>
          <Button
            variant="secondary"
            onClick={() => location.assign(loginOfThisScreen())}
            disabled={entering}
          >
            Ir para a tela de login
          </Button>
          <Button type="submit" disabled={entering}>
            {entering ? (
              <>
                <Spinner size={15} />
                Entrando...
              </>
            ) : (
              'Entrar'
            )}
          </Button>
        </div>
      </form>
    </div>
  )
}
