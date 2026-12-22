-- O XML da nota, e nao o endereco dele — RNF-037, NR-267.
--
-- O XML autorizado E o documento fiscal, com guarda legal de cinco anos, e a
-- 0002 ja dizia que ele moraria aqui: "guardar so o caminho_xml seria guardar
-- um link para a casa de outra pessoa". O emissor devolve o CAMINHO, e era ele
-- que ia parar em `invoices.xml`.
--
-- A partir daqui `xml` so tem documento, e `xml_path` o endereco de onde baixar.
-- Quem baixa e um job do worker: a nota nao espera por isso, e o arquivo pode
-- demorar um pouco para existir no provedor.
--
-- O volume cabe no banco: um XML de NFC-e tem de 5 a 10 KB, e o Postgres o
-- comprime (TOAST). Foto e anexo continuam esperando o armazenamento (NR-015).

ALTER TABLE invoices ADD COLUMN cancellation_xml_path text;

UPDATE invoices SET xml_path = xml, xml = NULL WHERE xml LIKE '/%';
UPDATE invoices SET cancellation_xml_path = cancellation_xml, cancellation_xml = NULL
 WHERE cancellation_xml LIKE '/%';

ALTER TABLE service_invoices
  ADD COLUMN xml text,
  ADD COLUMN cancellation_xml text,
  ADD COLUMN cancellation_xml_path text;

-- O job pergunta "o que falta baixar", loja por loja. Parcial: com tudo em dia,
-- o indice fica vazio.
CREATE INDEX invoices_xml_a_baixar ON invoices (company_id, created_at)
  WHERE (xml IS NULL AND xml_path IS NOT NULL)
     OR (cancellation_xml IS NULL AND cancellation_xml_path IS NOT NULL);
CREATE INDEX service_invoices_xml_a_baixar ON service_invoices (company_id, created_at)
  WHERE (xml IS NULL AND xml_path IS NOT NULL)
     OR (cancellation_xml IS NULL AND cancellation_xml_path IS NOT NULL);

COMMENT ON COLUMN invoices.xml IS
  'O documento fiscal (RNF-037). Nulo ate o job baixar o que esta em xml_path.';
COMMENT ON COLUMN service_invoices.xml IS
  'O documento fiscal (RNF-037). Nulo ate o job baixar o que esta em xml_path.';
