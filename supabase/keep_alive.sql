-- Run once in the Supabase SQL editor. The keep-alive workflow calls it daily so the
-- project sees a real database query; it reads nothing and returns 1.
create or replace function public.keep_alive()
returns integer
language sql
stable
security invoker
set search_path = ''
as $$ select 1 $$;

revoke execute on function public.keep_alive() from public;
grant execute on function public.keep_alive() to anon;
