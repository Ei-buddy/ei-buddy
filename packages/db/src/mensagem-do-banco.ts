/**
 * O texto das funcoes SQL, escrito para a tela.
 *
 * As funcoes de conexao e de parceria recusam com `RAISE EXCEPTION`, em
 * ASCII, e o repositorio repassa a frase para quem usa o sistema. Migration
 * aplicada nao se edita, e recriar cada funcao so para acentuar traria risco sem
 * mudar regra nenhuma: a troca fica aqui, na borda. Um teste confere que toda
 * frase sem acento destas migrations esta na lista.
 */
const COM_ACENTO: ReadonlyMap<string, string> = new Map([
  /* 0009_conexao_entre_usuarios */
  [
    'Nao e possivel pedir conexao com a propria empresa.',
    'Não é possível pedir conexão com a própria empresa.',
  ],
  ['Empresa alvo nao encontrada ou inativa.', 'Empresa não encontrada ou inativa.'],
  ['Pedido de conexao nao encontrado.', 'Pedido de conexão não encontrado.'],
  ['Este pedido ja foi respondido.', 'Este pedido já foi respondido.'],
  ['Voce nao faz parte desta conexao.', 'Você não faz parte desta conexão.'],
  ['Este pedido ja foi encerrado.', 'Este pedido já foi encerrado.'],
  /* 0014_conta_de_parceiro_e_cupons */
  ['Chave PIX e obrigatoria.', 'A chave PIX é obrigatória.'],
  ['Empresa nao encontrada.', 'Empresa não encontrada.'],
  [
    'So e possivel reenviar uma candidatura recusada.',
    'Só é possível reenviar uma candidatura recusada.',
  ],
  ['Candidatura nao encontrada.', 'Candidatura não encontrada.'],
  ['Esta candidatura ja foi revisada.', 'Esta candidatura já foi revisada.'],
])

export function mensagemDoBanco(crua: string): string {
  return COM_ACENTO.get(crua) ?? crua
}
