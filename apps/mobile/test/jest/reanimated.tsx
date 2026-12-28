/**
 * O Reanimated anima na thread de interface do aparelho, e o substituto que ele
 * publica (`react-native-reanimated/mock`) nao carrega sob o jest-expo na 4.6.
 * Aqui so o que a sanfona usa: sem animacao, o conteudo aparece na hora.
 */
import { Text, View } from 'react-native'

const transition = { duration: () => undefined }

export default { View, Text }
export const FadeIn = transition
export const FadeOut = transition
export const LinearTransition = transition
export const useAnimatedStyle = <Style,>(style: () => Style): Style => style()
export const withTiming = <Value,>(value: Value): Value => value
