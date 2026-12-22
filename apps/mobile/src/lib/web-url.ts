/**
 * O endereco do site. O app abre nele as paginas legais e manda para ele os
 * erros de tela, que o nosso servidor repassa ao Sentry (NR-403).
 */
export const WEB_URL = process.env.EXPO_PUBLIC_WEB_URL ?? 'http://localhost:3100'
