import { corsHeaders, jsonResponse, serveWithCors } from '../_shared/cors.ts';
import { requireAdmin, requireUser } from '../_shared/auth.ts';
import { encryptSecret } from '../_shared/crypto.ts';
import { ADOBE_REGIONS, discoverAdobeAccount, loadAdobeAccess } from '../_shared/adobesign.ts';

// The organization's integration providers other than Salesforce (which has
// its own function, sf-connection). "list" is open to every signed-in user, so
// the app knows which e-signature providers it can offer; it never returns a
// secret. Connecting, testing and removing are admin-only.

const MANAGED_HERE = ['adobe_sign'];

// deno-lint-ignore no-explicit-any
function publicRow(row: any) {
  return {
    provider: row.provider,
    status: row.status,
    account: row.username || '',
    detail: row.config?.company || '',
    region: row.config?.region || 'auto',
    lastTestedAt: row.last_tested_at,
    lastError: row.last_error,
    connectedAt: row.created_at,
  };
}

serveWithCors(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  let body: Record<string, unknown> = {};
  try {
    body = await req.json();
  } catch {
    return jsonResponse({ error: 'Invalid request.' }, 400);
  }
  const action = String(body.action || 'list');

  if (action === 'list') {
    const auth = await requireUser(req);
    if ('error' in auth) return jsonResponse({ error: auth.error }, auth.status);
    const { data, error } = await auth.admin
      .from('integrations')
      .select('provider, status, username, config, last_tested_at, last_error, created_at')
      .eq('tenant_id', auth.tenantId);
    if (error) return jsonResponse({ error: 'Could not load the integrations.' }, 500);
    return jsonResponse({ integrations: (data || []).map(publicRow) });
  }

  const auth = await requireAdmin(req);
  if ('error' in auth) return jsonResponse({ error: auth.error }, auth.status);
  const provider = String(body.provider || '');
  if (!MANAGED_HERE.includes(provider)) return jsonResponse({ error: 'This provider is not available yet.' }, 400);

  const now = new Date().toISOString();
  try {
    if (action === 'connect') {
      const key = String(body.integrationKey || '').trim();
      const region = String(body.region || 'auto');
      if (!/^[A-Za-z0-9*_\-.]{20,400}$/.test(key)) return jsonResponse({ error: 'Paste the integration key from Adobe Acrobat Sign.' }, 400);
      if (!ADOBE_REGIONS[region]) return jsonResponse({ error: 'Unknown region.' }, 400);

      let account;
      try {
        account = await discoverAdobeAccount(key, region);
      } catch (err) {
        return jsonResponse({ error: err instanceof Error ? err.message : 'Adobe Sign rejected the key.' }, 400);
      }
      const { error } = await auth.admin.from('integrations').upsert(
        {
          tenant_id: auth.tenantId,
          provider,
          instance_url: account.apiBase,
          username: account.email,
          secret_enc: await encryptSecret(key),
          config: { region, company: account.company },
          status: 'connected',
          last_error: null,
          last_tested_at: now,
          connected_by: auth.user.id,
          updated_at: now,
        },
        { onConflict: 'tenant_id,provider' }
      );
      if (error) throw error;
      await auth.admin.from('audit_log').insert({
        tenant_id: auth.tenantId, actor_email: auth.user.email ?? '', action: 'updated', object_type: 'settings',
        object_id: auth.tenantId, object_label: 'Adobe Acrobat Sign', details: { connected: true, account: account.email },
      });
      return jsonResponse({ ok: true, account: account.email });
    }

    if (action === 'test') {
      const access = await loadAdobeAccess(auth.admin, auth.tenantId);
      if (!access) return jsonResponse({ error: 'Adobe Sign is not connected.' }, 400);
      try {
        await discoverAdobeAccount(access.key, 'auto');
        await auth.admin.from('integrations').update({ status: 'connected', last_error: null, last_tested_at: now, updated_at: now })
          .eq('tenant_id', auth.tenantId).eq('provider', provider);
        return jsonResponse({ ok: true });
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Test failed.';
        await auth.admin.from('integrations').update({ status: 'error', last_error: message.slice(0, 500), last_tested_at: now, updated_at: now })
          .eq('tenant_id', auth.tenantId).eq('provider', provider);
        return jsonResponse({ ok: false, error: message });
      }
    }

    if (action === 'disconnect') {
      await auth.admin.from('integrations').delete().eq('tenant_id', auth.tenantId).eq('provider', provider);
      await auth.admin.from('audit_log').insert({
        tenant_id: auth.tenantId, actor_email: auth.user.email ?? '', action: 'updated', object_type: 'settings',
        object_id: auth.tenantId, object_label: 'Adobe Acrobat Sign', details: { connected: false },
      });
      return jsonResponse({ ok: true });
    }

    return jsonResponse({ error: 'Unknown action.' }, 400);
  } catch (err) {
    console.error('Integrations error:', err);
    return jsonResponse({ error: 'Could not update the integration.' }, 500);
  }
});
