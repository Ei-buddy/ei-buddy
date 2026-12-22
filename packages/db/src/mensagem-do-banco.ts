/**
 * O texto das funcoes SQL, escrito para a tela.
 *
 * As funcoes de conexao, parceria e cupom recusam com `RAISE EXCEPTION`, em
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
  ['Cupom nao encontrado.', 'Não encontramos este cupom.'],
  ['Este cupom ainda nao foi ativado.', 'Este cupom ainda não foi ativado.'],
  ['Este cupom foi revogado.', 'Este cupom não está mais válido.'],
  ['Este cupom expirou.', 'Este cupom venceu.'],
  ['Este cupom atingiu o limite de uso.', 'Este cupom já atingiu o limite de usos.'],
  ['Esta empresa ja resgatou um cupom antes.', 'Esta loja já usou um cupom.'],
  [
    'Nao e possivel resgatar o proprio cupom.',
    'Este cupom é da sua própria loja, e só vale para quem você indicar.',
  ],
  /* 0063_comissao_do_parceiro */
  ['Parceiro nao encontrado.', 'Parceiro não encontrado.'],
  [
    'O valor passa do que ha a pagar a este Parceiro.',
    'O valor passa do que há a pagar a este Parceiro.',
  ],
])

export function mensagemDoBanco(crua: string): string {
  return COM_ACENTO.get(crua) ?? crua
}

/**
 * A frase escrita pela funcao (`RAISE EXCEPTION`), e nao um erro qualquer do
 * banco: conexao caida e timeout tambem tem `code`, e a mensagem deles nao e
 * para a tela.
 */
const RECUSA_DA_FUNCAO = 'P0001'

export function ehRecusaDaFuncao(erro: unknown): erro is { code: string; message: string } {
  return (
    typeof erro === 'object' && erro !== null && 'code' in erro && erro.code === RECUSA_DA_FUNCAO
  )
}
