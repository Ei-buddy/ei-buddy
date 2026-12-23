import { Alert, type AlertButton } from 'react-native'
import { act } from '@testing-library/react-native'

/**
 * O alerta do sistema nao existe na arvore de componentes: e desenhado pelo
 * aparelho. Aqui ele e anotado, para o teste ler o que a pessoa leria e tocar
 * no botao que ela tocaria.
 */
type ShownAlert = { title: string; message: string; buttons: AlertButton[] }

let shown: ShownAlert[] = []

export const nativeAlert = {
  install(): void {
    shown = []
    jest.spyOn(Alert, 'alert').mockImplementation((title, message, buttons) => {
      shown.push({ title, message: message ?? '', buttons: buttons ?? [] })
    })
  },

  /** O ultimo alerta aberto, ou `undefined` se nenhum abriu. */
  last(): { title: string; message: string } | undefined {
    const alert = shown.at(-1)
    return alert && { title: alert.title, message: alert.message }
  },

  async tap(label: string): Promise<void> {
    const button = shown.at(-1)?.buttons.find((b) => b.text === label)
    if (!button) throw new Error(`O alerta aberto nao tem o botao "${label}".`)
    await act(async () => button.onPress?.())
  },
}
