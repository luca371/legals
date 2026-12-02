import { decryptSecret } from './crypto.ts';

// Adobe Acrobat Sign (REST API v6), connected per organization with an
// integration key that an Adobe Sign account admin creates (Account > Acrobat
// Sign API > API Information > Integration Key). The key is stored encrypted
// in integrations.secret_enc; the account's API address in instance_url.

export const ADOBE_REGIONS: Record<string, string> = {
  auto: 'https://api.adobesign.com/',
  na1: 'https://api.na1.adobesign.com/',
  na2: 'https://api.na2.adobesign.com/',
  na3: 'https://api.na3.adobesign.com/',
  na4: 'https://api.na4.adobesign.com/',
  eu1: 'https://api.eu1.adobesign.com/',
  eu2: 'https://api.eu2.adobesign.com/',
  jp1: 'https://api.jp1.adobesign.com/',
  au1: 'https://api.au1.adobesign.com/',
  in1: 'https://api.in1.adobesign.com/',
};

export type AdobeAccess = { apiBase: string; key: string };

async function adobeError(response: Response, what: string) {
  const text = await response.text().catch(() => '');
  let message = text.slice(0, 300);
  try {
    const body = JSON.parse(text);
    message = body.message || body.code || message;
  } catch {
    // keep the raw text
  }
  return new Error(`Adobe Sign ${what} failed (${response.status}): ${message}`);
}

const v6 = (apiBase: string, path: string) => `${apiBase.replace(/\/+$/, '')}/api/rest/v6/${path}`;

// Finds the account's own API address and checks the key works.
export async function discoverAdobeAccount(key: string, region = 'auto') {
  const start = ADOBE_REGIONS[region] || ADOBE_REGIONS.auto;
  const base = await fetch(v6(start, 'baseUris'), { headers: { Authorization: `Bearer ${key}` } });
  if (!base.ok) throw await adobeError(base, 'sign-in');
  const { apiAccessPoint } = await base.json();
  if (!apiAccessPoint || !/^https:\/\/[a-z0-9.-]+\.(adobesign|echosign)\.com\/?$/i.test(apiAccessPoint)) {
    throw new Error('Adobe Sign returned an unexpected API address.');
  }
  const me = await fetch(v6(apiAccessPoint, 'users/me'), { headers: { Authorization: `Bearer ${key}` } });
  if (!me.ok) throw await adobeError(me, 'account check');
  const user = await me.json();
  return { apiBase: apiAccessPoint as string, email: String(user.email || ''), company: String(user.company || '') };
}

// deno-lint-ignore no-explicit-any
export async function loadAdobeAccess(admin: any, tenantId: string): Promise<AdobeAccess | null> {
  const { data } = await admin
    .from('integrations')
    .select('instance_url, secret_enc, status')
    .eq('tenant_id', tenantId)
    .eq('provider', 'adobe_sign')
    .maybeSingle();
  if (!data?.secret_enc || !data.instance_url) return null;
  return { apiBase: data.instance_url, key: await decryptSecret(data.secret_enc) };
}

const MIME: Record<string, string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  doc: 'application/msword',
};

function base64ToBytes(b64: string) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

function bytesToBase64(bytes: Uint8Array) {
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  return btoa(bin);
}

type Doc = { documentBase64: string; documentName?: string; fileExtension?: string };
type Person = { email: string; name?: string };

// Uploads the documents and sends one agreement, signers in order.
export async function sendAdobeAgreement(
  access: AdobeAccess,
  { documents, signers, ccRecipients, name, message }: { documents: Doc[]; signers: Person[]; ccRecipients?: Person[]; name: string; message?: string }
) {
  const fileInfos = [];
  for (const [i, d] of documents.entries()) {
    const ext = String(d.fileExtension || 'pdf').toLowerCase().replace(/^\./, '');
    const fileName = `${String(d.documentName || `document-${i + 1}`).replace(/\.[^./]+$/, '')}.${ext}`;
    const form = new FormData();
    form.append('File-Name', fileName);
    form.append('Mime-Type', MIME[ext] || 'application/octet-stream');
    form.append('File', new Blob([base64ToBytes(d.documentBase64)], { type: MIME[ext] || 'application/octet-stream' }), fileName);
    const up = await fetch(v6(access.apiBase, 'transientDocuments'), {
      method: 'POST',
      headers: { Authorization: `Bearer ${access.key}` },
      body: form,
    });
    if (!up.ok) throw await adobeError(up, 'upload');
    const { transientDocumentId } = await up.json();
    fileInfos.push({ transientDocumentId });
  }

  const body = {
    fileInfos,
    name: name.slice(0, 255),
    message: (message || '').slice(0, 1000),
    participantSetsInfo: signers.map((s, i) => ({ memberInfos: [{ email: s.email }], order: i + 1, role: 'SIGNER' })),
    ccs: (ccRecipients || []).filter((c) => c.email).map((c) => ({ email: c.email })),
    signatureType: 'ESIGN',
    state: 'IN_PROCESS',
  };
  const res = await fetch(v6(access.apiBase, 'agreements'), {
    method: 'POST',
    headers: { Authorization: `Bearer ${access.key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw await adobeError(res, 'send');
  const { id } = await res.json();
  return { envelopeId: id as string, status: 'sent' };
}

// Adobe's states, in the words the app already uses for DocuSign envelopes.
export function mapAdobeStatus(status: string) {
  const s = String(status || '').toUpperCase();
  if (['SIGNED', 'APPROVED', 'ACCEPTED', 'DELIVERED', 'FORM_FILLED', 'COMPLETED'].includes(s)) return 'completed';
  if (['CANCELLED', 'EXPIRED', 'ARCHIVED'].includes(s)) return 'voided';
  if (s === 'DECLINED') return 'declined';
  return 'sent';
}

export async function getAdobeStatus(access: AdobeAccess, agreementId: string) {
  const res = await fetch(v6(access.apiBase, `agreements/${encodeURIComponent(agreementId)}`), {
    headers: { Authorization: `Bearer ${access.key}` },
  });
  if (!res.ok) throw await adobeError(res, 'status check');
  const a = await res.json();
  return { status: mapAdobeStatus(a.status), providerStatus: a.status as string };
}

export async function getAdobeSignedDocument(access: AdobeAccess, agreementId: string) {
  const res = await fetch(v6(access.apiBase, `agreements/${encodeURIComponent(agreementId)}/combinedDocument`), {
    headers: { Authorization: `Bearer ${access.key}` },
  });
  if (!res.ok) throw await adobeError(res, 'document download');
  const bytes = new Uint8Array(await res.arrayBuffer());
  return { dataBase64: bytesToBase64(bytes), mimeType: 'application/pdf' };
}
