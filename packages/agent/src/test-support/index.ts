/** Dublês para testes de quem usa o agente (`apps/api`). Não vai para produção. */
export { modelThatAnswers, roteiroDoModelo } from './mock-model.js'
export type { ChamadaRecebida, EtapaRoteirizada, ModeloRoteirizado } from './mock-model.js'
export { createPhrasebookModel, PHRASEBOOK } from './phrasebook-model.js'
export type { PhrasebookEntry } from './phrasebook-model.js'
export {
  AGORA,
  CADASTRO_CLIENTE,
  cliente,
  criarLojaDeTeste,
  ctxDaEmpresa,
  produto,
} from './loja-de-teste.js'
export type { Gravacao, LojaDeTeste } from './loja-de-teste.js'
