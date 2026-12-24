-- Sprint 2 D2: no GigPay server holds a Stellar secret key any more.
-- Undoes 20261105120000_practice_wallet_funding_pool.sql. New practice wallets are funded only by Stellar's public
-- Friendbot. Deleting the key can't be undone, so the live site must no longer call the fund-practice-wallet Edge
-- Function when this runs; that function is then deleted in the Supabase dashboard.
drop function if exists public.gigpay_testnet_pool_secret();

do $$
begin
  if to_regclass('vault.secrets') is not null then
    delete from vault.secrets where name = 'gigpay_testnet_pool_secret';
  end if;
end $$;

drop table if exists public.practice_wallet_fundings;
