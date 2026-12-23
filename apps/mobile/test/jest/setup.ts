/**
 * A base de todo teste de tela do app — NR-432.
 *
 * So e falsificado o que NAO existe fora do aparelho (armazenamento, camera,
 * audio) e a rede (`fetch`). Os nossos modulos sao os de verdade.
 */
import { discardUsage } from '@/lib/usage-events'
import { fakeApi, reply } from '../support/fake-api'
import { nativeAlert } from '../support/native-alert'

jest.mock('@react-native-async-storage/async-storage', () =>
  jest.requireActual('@react-native-async-storage/async-storage/jest'),
)

jest.mock('expo-secure-store', () => {
  const values = new Map<string, string>()
  return {
    WHEN_UNLOCKED_THIS_DEVICE_ONLY: 0,
    setItemAsync: async (key: string, value: string) => void values.set(key, value),
    getItemAsync: async (key: string) => values.get(key) ?? null,
    deleteItemAsync: async (key: string) => void values.delete(key),
  }
})

/* Sem camera: sobra o campo de digitar o codigo, que e o mesmo caminho do bipe. */
jest.mock('expo-camera', () => ({
  CameraView: () => null,
  useCameraPermissions: () => [{ granted: false }, async () => ({ granted: false })],
}))

jest.mock('expo-audio', () => ({
  createAudioPlayer: () => ({ play: () => undefined, seekTo: async () => undefined }),
}))

jest.mock('react-native-reanimated', () => jest.requireActual('./reanimated'))

beforeEach(() => {
  fakeApi.install()
  nativeAlert.install()
  /* Toda tela mede o uso; quem testa a medicao troca estas respostas — NR-414. */
  discardUsage()
  fakeApi.on('POST /usage-events', reply({ accepted: 1, rejected: [] }, 202))
  fakeApi.on('POST /usage-events/anonymous', reply(undefined, 202))
})

afterEach(() => {
  /* Rota que o teste nao declarou reprova: a tela passou a pedir outra coisa. */
  fakeApi.assertNoUnexpectedCalls()
  fakeApi.restore()
})
