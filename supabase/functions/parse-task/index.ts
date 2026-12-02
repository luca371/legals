import { corsHeaders, jsonResponse, serveWithCors } from '../_shared/cors.ts';
import { logAi } from '../_shared/ai-log.ts';
import { ANTHROPIC_MODEL, callAnthropic } from '../_shared/anthropic.ts';
import { requireWriter } from '../_shared/auth.ts';
import { enforceAiLimit } from '../_shared/ratelimit.ts';

// "Quick add": turns one sentence ("Ana to send the insurance certificate for
// Thames by Friday") into a task the user confirms before it is created.
// People and agreements are matched only against the caller's own organization.

const TYPES = ['review', 'approval', 'signature', 'renewal', 'obligation', 'other'];
const PRIORITIES = ['low', 'normal', 'high'];
const RECURRENCES = ['', 'weekly', 'monthly', 'quarterly', 'yearly'];

const SYSTEM_PROMPT = `You turn one sentence written by a user of a contract management tool into a task. The sentence may be in any language (often Romanian or English). Write the task title and details in the same language as the sentence.

You are given today's date and weekday, the people in the organization (email and name) and its agreements (id, title, accounts).

Rules:
- "title": short imperative title, without the person's name or the date (e.g. "Send the insurance certificate").
- "assigneeEmail": the email of the person the task is for, matched by name or email from the given people only. null if the sentence names nobody, or means the writer themselves ("me", "eu", "I").
- "agreementId": the id of the agreement the sentence refers to (by title or by account/company name), from the given agreements only. null if none clearly matches; if several match equally, null.
- "dueDate": YYYY-MM-DD, resolved against today ("Friday" = the next Friday, "tomorrow", "in 2 weeks", "end of month"). null if no date is given.
- "taskType": one of review, approval, signature, renewal, obligation, other.
- "priority": "high" if the sentence says urgent / important / ASAP, "low" if it says low priority / whenever, else "normal".
- "recurrence": "weekly", "monthly", "quarterly" or "yearly" if the sentence says it repeats, else "".
- "checklist": an array of short steps only if the sentence lists several steps, else [].
- "details": anything else useful from the sentence, else "".

Answer with only a JSON object, wrapped like this: <answer>{"title": "...", "assigneeEmail": null, "agreementId": null, "dueDate": null, "taskType": "other", "priority": "normal", "recurrence": "", "checklist": [], "details": ""}</answer>`;

serveWithCors(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }
  const auth = await requireWriter(req);
  if ('error' in auth) return jsonResponse({ error: auth.error }, auth.status);
  const limited = await enforceAiLimit(auth, 'parse-task');
  if (limited) return limited;

  try {
    const { text, today } = await req.json();
    const sentence = String(text || '').trim().slice(0, 1000);
    if (!sentence) return jsonResponse({ error: 'Write what needs to be done.' }, 400);
    const day = /^\d{4}-\d{2}-\d{2}$/.test(String(today || '')) ? String(today) : new Date().toISOString().slice(0, 10);
    const weekday = new Date(`${day}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' });

    const [{ data: users }, { data: agreements }] = await Promise.all([
      auth.admin.from('users').select('email, first_name, last_name')
        .eq('tenant_id', auth.tenantId).eq('is_deleted', false).eq('is_active', true).limit(300),
      auth.admin.from('agreements').select('id, title, account_name, account2_name')
        .eq('tenant_id', auth.tenantId).order('updated_at', { ascending: false }).limit(300),
    ]);
    const people = (users || []).map((u: Record<string, string>) => ({
      email: String(u.email || '').toLowerCase(),
      name: `${u.first_name || ''} ${u.last_name || ''}`.trim(),
    }));
    const deals = (agreements || []).map((a: Record<string, string>) => ({
      id: a.id,
      title: a.title,
      accounts: [a.account_name, a.account2_name].filter(Boolean).join(' / '),
    }));

    const data = await callAnthropic(Deno.env.get('ANTHROPIC_API_KEY') ?? '', {
      model: ANTHROPIC_MODEL,
      max_tokens: 800,
      system: SYSTEM_PROMPT,
      messages: [{
        role: 'user',
        content: `Today: ${day} (${weekday}).\nThe writer: ${String(auth.user.email || '').toLowerCase()}\n\nPeople:\n${JSON.stringify(people)}\n\nAgreements:\n${JSON.stringify(deals)}\n\nSentence:\n"""\n${sentence}\n"""`,
      }],
    });
    const raw = (data.content || []).find((c: { type: string }) => c.type === 'text')?.text || '';
    const body = (raw.match(/<answer>([\s\S]*?)<\/answer>/)?.[1] || raw).replace(/```json|```/g, '');
    const json = body.match(/\{[\s\S]*\}/)?.[0];
    if (!json) throw new Error('No JSON in the answer.');
    const r = JSON.parse(json);

    const email = String(r.assigneeEmail || '').toLowerCase();
    await logAi(auth, 'parse-task', [
      { role: 'user', content: sentence },
      {
        role: 'assistant',
        content: `Task: ${String(r.title || '')}${r.dueDate ? `, due ${r.dueDate}` : ''}${email ? `, for ${email}` : ''}`,
        inputTokens: data.usage?.input_tokens ?? 0,
        outputTokens: data.usage?.output_tokens ?? 0,
      },
    ]);
    return jsonResponse({
      title: String(r.title || sentence).slice(0, 200),
      details: String(r.details || '').slice(0, 2000),
      assigneeEmail: people.some((p) => p.email === email) ? email : '',
      agreementId: deals.some((a) => a.id === r.agreementId) ? r.agreementId : '',
      dueDate: /^\d{4}-\d{2}-\d{2}$/.test(String(r.dueDate || '')) ? r.dueDate : '',
      taskType: TYPES.includes(r.taskType) ? r.taskType : 'other',
      priority: PRIORITIES.includes(r.priority) ? r.priority : 'normal',
      recurrence: RECURRENCES.includes(r.recurrence) ? r.recurrence : '',
      checklist: Array.isArray(r.checklist)
        ? r.checklist.map((s: unknown) => String(s).trim()).filter(Boolean).slice(0, 20).map((s: string) => ({ text: s.slice(0, 200), done: false }))
        : [],
    });
  } catch (err) {
    console.error('Parse task error:', err);
    return jsonResponse({ error: 'Could not understand the task. Try again or fill it in by hand.' }, 500);
  }
});
