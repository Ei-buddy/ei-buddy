/**
 * O link do WhatsApp, ou nulo sem telefone.
 *
 * O telefone chega so com digitos, com ou sem o 55: sem o pais, o `wa.me`
 * abre uma conversa com um numero que nao existe.
 */
export function linkDoWhatsApp(celular: string | null): string | null {
  const digitos = (celular ?? '').replace(/\D/g, '')
  if (digitos.length < 10) return null
  return `https://wa.me/${digitos.startsWith('55') && digitos.length > 11 ? digitos : `55${digitos}`}`
}
