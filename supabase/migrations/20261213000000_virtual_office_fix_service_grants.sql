-- Perbaikan izin server Virtual Office.
-- Edge Function memakai service role; tabel yang dibuat lewat SQL Editor
-- harus memberi hak eksplisit ke service_role agar PostgREST tidak menolak.
grant usage on schema public to service_role;
grant all privileges on all tables in schema public to service_role;
grant all privileges on all sequences in schema public to service_role;
grant execute on all functions in schema public to service_role;
alter default privileges in schema public grant all on tables to service_role;
alter default privileges in schema public grant all on sequences to service_role;
alter default privileges in schema public grant execute on functions to service_role;
