// The AI audit trail (table ai_interactions): one row per question, answer or
// tool step. Logging must never break the AI call it records, so every error
// is swallowed and only written to the function log.

const MAX_CHARS = 20000;

type Auth = {
  // deno-lint-ignore no-explicit-any
  admin: any;
  user: { id: string; email?: string };
  tenantId: string;
};

export type AiLogEntry = {
  role: 'user' | 'assistant' | 'tool' | 'error';
  content: string;
  sessionId?: string | null;
  subjectType?: string | null;
  subjectId?: string | null;
  inputTokens?: number;
  outputTokens?: number;
};

export async function logAi(auth: Auth, fn: string, entries: AiLogEntry | AiLogEntry[]) {
  try {
    const list = (Array.isArray(entries) ? entries : [entries]).filter((e) => e && String(e.content || '').trim());
    if (!list.length) return;
    const { error } = await auth.admin.from('ai_interactions').insert(
      list.map((e) => ({
        tenant_id: auth.tenantId,
        user_id: auth.user.id,
        actor_email: String(auth.user.email || '').toLowerCase(),
        fn,
        session_id: e.sessionId ? String(e.sessionId).slice(0, 100) : null,
        role: e.role,
        content: String(e.content).slice(0, MAX_CHARS),
        subject_type: e.subjectType ?? null,
        subject_id: e.subjectId != null ? String(e.subjectId) : null,
        input_tokens: e.inputTokens ?? 0,
        output_tokens: e.outputTokens ?? 0,
      }))
    );
    if (error) console.error('AI log insert failed:', error);
  } catch (err) {
    console.error('AI log failed:', err);
  }
}

// The text a user typed in an Anthropic-style message, or '' for tool results.
// deno-lint-ignore no-explicit-any
export function userText(message: any): string {
  if (!message || message.role !== 'user') return '';
  if (typeof message.content === 'string') return message.content;
  if (Array.isArray(message.content)) {
    return message.content
      .filter((b: { type?: string }) => b?.type === 'text')
      .map((b: { text?: string }) => b.text || '')
      .join('\n');
  }
  return '';
}
