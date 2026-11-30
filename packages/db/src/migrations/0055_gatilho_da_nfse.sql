-- Gatilho (webhook) da NFS-e na Focus — NR-245.
--
-- A Focus avisa a nossa api quando uma NFS-e muda de estado, e a api adianta a
-- consulta que o worker faria minutos depois. O gatilho e cadastrado uma vez
-- por empresa e por AMBIENTE — homologacao e producao sao servidores
-- diferentes na Focus, cada um com os seus gatilhos e com o seu token de
-- emissao, como as duas colunas de token da migration 0042.
--
-- Guardar o id e o que torna o cadastro idempotente: salvar a tela de Empresa
-- de novo nao cria outro gatilho, e com o id na mao da para apagar o certo.
-- Nao e segredo — o segredo do gatilho e derivado da SECRETS_KEY e nunca vai
-- para o banco.

ALTER TABLE company_fiscal_credentials
  ADD COLUMN focus_nfsen_hook_producao    text,
  ADD COLUMN focus_nfsen_hook_homologacao text;
