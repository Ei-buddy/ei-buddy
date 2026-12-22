-- Consumo e custo de cada turno do Buddy — NR-308, FR-017 a FR-019, RNF-072.
--
-- Ate aqui o consumo de IA era um contador em memoria, que contava etapas e
-- zerava a cada reinicio. Sem tokens gravados, ninguem sabia quanto uma loja
-- custa por mes.
--
-- ## Uma linha por turno, e so numero
--
-- O texto da conversa mora em `messages`, com expurgo de 30 dias. Aqui nao entra
-- nada dele: as unicas colunas de texto sao o canal, o modelo e o desfecho.
--
-- ## O custo e copiado, e pode ser nulo
--
-- `cost_usd_micros` guarda o custo com o preco do momento. Mudar a tabela de
-- precos (`MODEL_PRICES`, em `core`) nao reescreve o passado. Nulo e "sem
-- preco": zero diria que o turno foi de graca.
--
-- ## Reversao
--
-- `DROP TABLE ai_turns;`, sem outra dependencia. Perde o historico de custo, que
-- nao existe em outro lugar: copie a tabela antes. A versao anterior da api
-- convive com a tabela, entao reverter so o deploy nao exige nada aqui.

CREATE TABLE ai_turns (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id          uuid NOT NULL REFERENCES companies (id) ON DELETE RESTRICT,
  occurred_at         timestamptz NOT NULL,
  channel             text NOT NULL CHECK (channel IN ('app', 'whatsapp', 'api', 'job')),
  model               text NOT NULL CHECK (length(model) BETWEEN 1 AND 200),
  steps               integer NOT NULL CHECK (steps >= 0),
  input_tokens        integer NOT NULL CHECK (input_tokens >= 0),
  cached_input_tokens integer NOT NULL CHECK (cached_input_tokens >= 0),
  output_tokens       integer NOT NULL CHECK (output_tokens >= 0),
  cost_usd_micros     bigint CHECK (cost_usd_micros >= 0),
  duration_ms         integer NOT NULL CHECK (duration_ms >= 0),
  outcome             text NOT NULL
                        CHECK (outcome IN ('failed', 'recorded', 'corrected', 'proposed', 'declined', 'answered')),

  CONSTRAINT ai_turns_cache_dentro_da_entrada CHECK (cached_input_tokens <= input_tokens)
);

-- O mes de uma loja: e assim que o teto e as metricas leem.
CREATE INDEX ai_turns_por_periodo ON ai_turns (company_id, occurred_at DESC);

SELECT enable_tenant_isolation('ai_turns');

COMMENT ON TABLE ai_turns IS
  'Um registro por turno do Buddy: consumo, custo, duracao e desfecho (NR-308). Nenhum texto de conversa.';
COMMENT ON COLUMN ai_turns.input_tokens IS
  'Entrada total do turno, somando as etapas. Ja inclui cached_input_tokens.';
COMMENT ON COLUMN ai_turns.cost_usd_micros IS
  'Milionesimos de dolar, com o preco vigente no turno. Nulo = sem preco ou consumo nao informado; nunca zero por falta de dado.';
COMMENT ON COLUMN ai_turns.outcome IS
  'Desfecho do turno. M5 = os que nao sao failed nem corrected, sobre todos. Definicoes em core/ports/ai-turns.ts.';
