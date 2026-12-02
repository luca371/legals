import { invokeFunction } from './functionsClient';

// sessionId groups the turns of one conversation in the AI audit trail.
export async function sendToClaudeWithTools(messages, sessionId) {
  return invokeFunction('ask-ai', { messages, sessionId });
}
