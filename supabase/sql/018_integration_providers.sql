-- 018: more integration providers (Adobe Acrobat Sign first). Same table as
-- Salesforce; the provider's secret (e.g. an Adobe Sign integration key) is
-- stored AES-GCM encrypted in secret_enc, readable only by Edge Functions.
-- Run once: supabase db query --linked -f supabase/sql/018_integration_providers.sql

alter table public.integrations add column if not exists secret_enc text;
alter table public.integrations add column if not exists config jsonb not null default '{}'::jsonb;
