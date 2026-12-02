import { corsHeaders, jsonResponse, serveWithCors } from '../_shared/cors.ts';
import { requireUser, requireWriter } from '../_shared/auth.ts';
import { getAdobeSignedDocument, getAdobeStatus, loadAdobeAccess, sendAdobeAgreement } from '../_shared/adobesign.ts';

// Send for signature, check the status and fetch the signed PDF with the
// organization's own Adobe Acrobat Sign account. Each organization uses its own
// key, so it can only reach its own agreements.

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
  const action = String(body.action || '');

  const auth = action === 'send' ? await requireWriter(req) : await requireUser(req);
  if ('error' in auth) return jsonResponse({ error: auth.error }, auth.status);

  try {
    const access = await loadAdobeAccess(auth.admin, auth.tenantId);
    if (!access) return jsonResponse({ error: 'Adobe Acrobat Sign is not connected. An admin can connect it in Admin > Integrations.' }, 400);

    if (action === 'send') {
      // deno-lint-ignore no-explicit-any
      const { documents, signers, ccRecipients, emailSubject, emailMessage } = body as Record<string, any>;
      if (!Array.isArray(documents) || !documents.length || documents.some((d) => !d?.documentBase64)) {
        return jsonResponse({ error: 'At least one document is required.' }, 400);
      }
      if (!Array.isArray(signers) || !signers.length || signers.some((s) => !s?.email)) {
        return jsonResponse({ error: 'Every signer needs an email.' }, 400);
      }
      const result = await sendAdobeAgreement(access, {
        documents,
        signers,
        ccRecipients: Array.isArray(ccRecipients) ? ccRecipients : [],
        name: String(emailSubject || 'Please sign'),
        message: String(emailMessage || ''),
      });
      return jsonResponse(result);
    }

    const id = String(body.envelopeId || '');
    if (!/^[A-Za-z0-9_*\-]{8,200}$/.test(id)) return jsonResponse({ error: 'envelopeId is required.' }, 400);

    if (action === 'status') return jsonResponse(await getAdobeStatus(access, id));
    if (action === 'document') return jsonResponse(await getAdobeSignedDocument(access, id));
    return jsonResponse({ error: 'Unknown action.' }, 400);
  } catch (err) {
    console.error('Adobe Sign error:', err);
    return jsonResponse({ error: err instanceof Error ? err.message : 'Adobe Sign request failed.' }, 500);
  }
});
