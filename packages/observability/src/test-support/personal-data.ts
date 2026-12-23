/** Inventados. O CPF e valido na conta e reservado para teste. */
export const PERSONAL = {
  cpf: '529.982.247-25',
  cpfDigits: '52998224725',
  phone: '11987654321',
  email: 'maria.souza@exemplo.com.br',
  name: 'Maria Souza',
  amount: '1.234,56',
} as const

/** Pega qualquer um deles, inteiro ou em pedaco. */
export const ANY_PERSONAL = /529\.?982|98765|maria|souza|exemplo\.com|1\.?234,56/i

/** Todos na mesma frase, como uma mensagem de erro os traria. */
export const SENTENCE = Object.values(PERSONAL).join(' ')
