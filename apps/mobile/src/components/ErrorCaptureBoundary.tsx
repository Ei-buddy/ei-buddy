import { Component, type ReactNode } from 'react'
import { captureLastError } from '@/lib/error-capture'

type State = { readonly error?: unknown; readonly hasCrashed: boolean; readonly isSent: boolean }

/**
 * Avisa do erro de uma tela que quebrou ao desenhar — NR-403.
 *
 * Esse erro nao passa pelo tratamento global do React Native: sem isto o app
 * fecharia sem avisar. O final continua o de antes, um instante depois: o erro e
 * lancado de novo. A tela com "Tentar de novo" entra no lugar disto (NR-404).
 */
export class ErrorCaptureBoundary extends Component<{ children: ReactNode }, State> {
  override state: State = { hasCrashed: false, isSent: false }

  static getDerivedStateFromError(error: unknown): Partial<State> {
    return { error, hasCrashed: true }
  }

  override componentDidCatch(error: unknown): void {
    void captureLastError(error).then(() => this.setState({ isSent: true }))
  }

  override render(): ReactNode {
    if (!this.state.hasCrashed) return this.props.children
    if (this.state.isSent) throw this.state.error
    return null
  }
}
