import { invokeFunction } from './functionsClient';

// Providers other than Salesforce (see supabase/functions/integrations).
export async function listIntegrations() {
  const res = await invokeFunction('integrations', { action: 'list' });
  return res?.integrations || [];
}

export async function connectAdobeSign({ integrationKey, region }) {
  return invokeFunction('integrations', { action: 'connect', provider: 'adobe_sign', integrationKey, region });
}

export async function testIntegration(provider) {
  return invokeFunction('integrations', { action: 'test', provider });
}

export async function disconnectIntegration(provider) {
  return invokeFunction('integrations', { action: 'disconnect', provider });
}
