-- Produto ja avisado como abaixo do minimo — RF-026, NR-272.
--
-- O resumo de estoque baixo sai uma vez por dia. Sem lembrar do que ja foi
-- dito, o mesmo produto apareceria toda manha ate chegar a reposicao, e o
-- lojista aprenderia a ignorar o e-mail que diz o que acabou de faltar.
--
-- Preenchido quando o produto entra num resumo; volta a nulo quando o saldo
-- alcanca o minimo de novo. Cair outra vez e um aviso novo.

ALTER TABLE products
  ADD COLUMN low_stock_notified_at timestamptz;

COMMENT ON COLUMN products.low_stock_notified_at IS
  'Quando este produto entrou no resumo de estoque baixo (RF-026). Nulo = em dia, ou ainda nao avisado.';
