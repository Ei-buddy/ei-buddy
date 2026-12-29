import { fileURLToPath } from 'node:url'
import { EVAL_CASES } from './cases/index.js'
import { runCli } from './cli.js'
import { realModel } from './model.js'

const exitCode = await runCli({
  args: process.argv.slice(2),
  env: process.env,
  suite: EVAL_CASES,
  now: () => new Date(),
  outputFolder: fileURLToPath(new URL('./.relatorios', import.meta.url)),
  print: (line) => console.log(line),
  createModel: realModel,
})

/* `exit`, e não `exitCode`: uma chamada que não respondeu a tempo ainda segura o processo. */
process.exit(exitCode)
