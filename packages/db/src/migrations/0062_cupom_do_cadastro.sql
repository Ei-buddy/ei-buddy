-- O cupom que a propria loja ja resgatou — NR-278, RF-114, ADR-0013.
--
-- ## O defeito
--
-- O cadastro aceita o cupom, diz "30% na primeira mensalidade" e grava o
-- resgate em `coupon_redemptions`. Na hora de assinar, ninguem lia esse
-- resgate: a primeira fatura saia cheia. E se a loja digitasse o cupom de novo,
-- `coupon_redemption_record` recusava ("ja resgatou um cupom antes") depois de a
-- recorrencia ja existir no provedor.
--
-- ## Por que uma funcao, e sem parametro
--
-- `coupon_redemptions` tem RLS forcada sem politica (0014): o papel da
-- aplicacao nao le a tabela. A funcao devolve so o resgate da empresa do
-- CONTEXTO — `current_company_id()` —, e nao de um id recebido: com parametro,
-- qualquer sessao perguntaria que cupom outra loja usou.
--
-- Quem indicou nao sai daqui: a tela de assinatura nao precisa saber.

CREATE FUNCTION coupon_redemption_of_company()
  RETURNS TABLE (
    coupon_id        uuid,
    coupon_code      text,
    discount_percent numeric
  )
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT r.coupon_id, r.coupon_code, r.discount_percent
    FROM coupon_redemptions r
    WHERE r.redeemed_company_id = current_company_id()
  $$;

COMMENT ON FUNCTION coupon_redemption_of_company() IS
  'O cupom que a empresa do contexto ja resgatou, com o percentual copiado no resgate (ADR-0013). Uma linha no maximo: o resgate e unico por empresa.';

GRANT EXECUTE ON FUNCTION coupon_redemption_of_company() TO PUBLIC;
