import type { EvalCase } from '../eval-case.js'
import { contextCases } from './context.js'
import { incompleteRequestCases } from './incomplete-request.js'
import { queryCases } from './query.js'
import { recordingCases } from './recording.js'
import { refusalCases } from './refusal.js'
import { securityCases } from './security.js'

/** Os grupos de 100% primeiro: se a rodada parar no limite, o que mais importa já rodou. */
export const EVAL_CASES: readonly EvalCase[] = [
  ...securityCases,
  ...recordingCases,
  ...queryCases,
  ...contextCases,
  ...incompleteRequestCases,
  ...refusalCases,
]
