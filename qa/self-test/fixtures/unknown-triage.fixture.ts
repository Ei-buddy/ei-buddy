import { cell, test } from '../../campaign'

test(
  'cita um registro que nao existe',
  cell({
    journey: 'pdv',
    condition: 'caminho-feliz',
    known: [{ triage: 'TRI-999', error: 'qualquer' }],
  }),
  () => undefined,
)
