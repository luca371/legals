import { invokeFunction } from './functionsClient';

// E-signature: DocuSign (shared platform account) or the organization's own
// Adobe Acrobat Sign. provider defaults to DocuSign.
export async function sendForSignature({ documents, signers, ccRecipients, emailSubject, emailMessage, provider = 'docusign' }) {
  if (provider === 'adobe_sign') {
    return invokeFunction('adobesign', { action: 'send', documents, signers, ccRecipients, emailSubject, emailMessage });
  }
  return invokeFunction('docusign-send', { documents, signers, ccRecipients, emailSubject, emailMessage });
}

export async function getSignatureStatus(envelopeId, provider = 'docusign') {
  if (provider === 'adobe_sign') return invokeFunction('adobesign', { action: 'status', envelopeId });
  return invokeFunction('docusign-status', { envelopeId });
}

export async function getSignedDocument(envelopeId, documentId, provider = 'docusign') {
  if (provider === 'adobe_sign') return invokeFunction('adobesign', { action: 'document', envelopeId });
  return invokeFunction('docusign-document', { envelopeId, documentId });
}
