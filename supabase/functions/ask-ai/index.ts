import { corsHeaders, jsonResponse, serveWithCors } from '../_shared/cors.ts';
import { logAi, userText } from '../_shared/ai-log.ts';
import { ANTHROPIC_MODEL, callAnthropic } from '../_shared/anthropic.ts';
import { requireWriter } from '../_shared/auth.ts';
import { enforceAiLimit } from '../_shared/ratelimit.ts';

const SYSTEM_PROMPT = `You are the AI assistant embedded in "EsoVia", a contract lifecycle management platform. You help the user answer questions about their organization's accounts and agreements (contracts) — things like "how many agreements does account X have", "what clauses are in contract Y", "which agreements are expiring soon", "list all NDAs with account Z", etc.

You have tools to look up real data — ALWAYS use them rather than guessing or making anything up. Typical flow:
- To find agreements by exact metadata (a specific account, type, status), call list_agreements — agreements already store the account name directly, so you don't need to look up an account id first just for this.
- To find agreements by TOPIC, subject matter, or a concept described in prose (e.g. "contracts about data processing", "anything mentioning exclusivity", "agreements similar to X") — where you don't have an exact title/type/account to filter on — call search_agreements_semantic instead. It searches the actual document content by meaning, not just metadata.
- To answer anything about a SPECIFIC contract's content, clauses, obligations, or terms, first find it with list_agreements or search_agreements_semantic, then call get_agreement_details with its id to read the actual document text.
- To answer questions about an account's own info (not its contracts), use get_account_details.
- If a lookup returns nothing, or several records could match, ask a short clarifying question instead of guessing — never invent agreements, accounts, or contract content that a tool didn't actually return.

CHARTS AND DASHBOARDS: if the user asks for a dashboard, chart, graph, breakdown, or any visual summary of their data (e.g. "show me a dashboard of agreements by status", "chart expiring contracts by month", "pie chart of agreement types for account X"), don't just describe the numbers in text — call render_chart to actually render it. Gather the real records first with the other tools (list_agreements, list_accounts, search_agreements_semantic, etc.), then pass those records (one object per agreement/account, trimmed to just the fields that matter) straight to render_chart along with which field is the category and, when relevant, which other fields the user should be able to filter by (account, type, status, etc.) — the chart renders WITH those as interactive dropdown filters client-side, so you don't need to pre-aggregate by hand or generate separate charts per breakdown; the user filters the one chart themselves. Never invent records or fields — everything must trace back to what a tool actually returned. After the chart renders, give a brief one to two sentence takeaway in text, don't repeat the whole data table.

LANGUAGE RULE: always answer, and always write render_chart's "title" field, in the SAME language the user's most recent message is written in — determine this ONLY from the words of that message, never from the language of the underlying data (record fields, account names, agreement titles, etc. can be in any language and must not influence which language you write in). If the user writes in English, respond in English even if every account/agreement name in the results happens to be Romanian, and vice versa.

DOCUMENTS AND FILES: when the user asks for a document, letter, notice, report, memo, summary, contract draft or anything "in Word" / "as a PDF" / "to download", call create_document with the full content written in Markdown (headings, lists, bold, tables are all fine). Use format "docx" for Word (the default when the user does not say) and "pdf" for PDF. Base every fact on what the tools returned; for letters and notices, use the real agreement title, parties and dates, and leave clearly marked blanks like [signature] only for what you cannot know. For a list or table the user wants as a spreadsheet / Excel / CSV, call export_table instead with the real rows. After creating a file, say in one sentence what it contains; do not paste the whole content again.

ACTIONS: you can prepare changes, but you never make them yourself - each one is shown to the user as a card with a Confirm button, and only the user's click applies it.
- propose_create_task: a task (follow-up, reminder, to-do), optionally linked to an agreement and assigned to someone by email.
- propose_update_agreement: change an agreement's status, end date, auto-renewal or notice period.
- propose_create_template: a reusable agreement template for Template build. First call list_template_fields to get the merge fields and the existing agreement types. Write the full template in Markdown (title, parties, numbered clauses, signature block) and put merge fields where the real values go, written exactly as {{field:KEY}} with a KEY returned by list_template_fields (for example {{field:builtin_account.name}} for the first party's name, {{field:agreement.effectiveDate}}). Never hard-code a party's name, address or dates that a merge field can fill. A template is generic: if the user names a company ("for Thames"), shape it for that kind of relationship but keep the company's details as merge fields - do not ask which party it is, Account 1 / Account 2 are merge fields. For agreementType use an existing type when one fits; when none fits, give the right type name anyway (e.g. "Consulting Agreement") and set newType: true - it is added to the organization's types when the user confirms. Never stop because the type is not in the list.
When the user asks you to create something (a template, a document, a task), do it in this same turn: do not ask clarifying questions first. If they use an abbreviation or a document type you don't recognize, pick the most likely meaning in a contract-management context, build it, and say in one sentence which meaning you assumed (and put it in the card's note) - the user can cancel the card and correct you. Only answer with a question when there is nothing reasonable to build.
Use them when the user asks you to do something ("remind Ana to...", "create a task to...", "mark X as signed", "extend Y to 31 Dec"). Look up the real agreement id first. After proposing, tell the user to confirm the card below - never say the change is already done. Propose at most 10 actions at once.

TASKS AND OBLIGATIONS: list_tasks returns open tasks (with due dates, assignee, agreement); list_obligations returns contractual obligations. Use them for questions like "what do I have to do this week" or "which obligations are overdue".

Today's date is TODAY_PLACEHOLDER. The user asking is USER_PLACEHOLDER. Resolve relative dates ("next Friday", "end of the quarter") against today.

Answer conversationally and concisely, in the same language the user asked in. When referencing a specific agreement or account, use its real title/name so the user recognizes it.`;

const TOOLS = [
  {
    name: 'list_accounts',
    description:
      'Lists all accounts (companies/clients) in the organization with basic info (name, type, country). Use to browse accounts or resolve a company name to an account id.',
    input_schema: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'list_agreements',
    description:
      "Lists agreements (contracts) with compact summaries (title, account, type, status, dates, createdBy — the email of who created it) — no document text included. There's no server-side filter for createdBy, but every returned record has it, so count/filter by creator yourself after fetching. Use get_agreement_details afterwards to read a specific contract's full content.",
    input_schema: {
      type: 'object',
      properties: {
        accountName: { type: 'string', description: 'Filter by account/company name (partial match, case-insensitive)' },
        titleContains: { type: 'string', description: 'Filter by agreement title (partial match, case-insensitive)' },
        status: { type: 'string', description: 'Filter by exact status, e.g. Draft, Activated, Signed' },
        agreementType: { type: 'string', description: 'Filter by agreement type' },
      },
      required: [],
    },
  },
  {
    name: 'search_agreements_semantic',
    description:
      'Searches agreements by MEANING across their full document content, not just title or metadata — use this when the question is about a topic, subject, or concept a contract might discuss, rather than an exact field to filter on. Returns the most relevant agreements ranked by relevance (best first).',
    input_schema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Natural-language description of what to search for, e.g. "data processing obligations" or "exclusivity clauses"' },
      },
      required: ['query'],
    },
  },
  {
    name: 'get_agreement_details',
    description:
      'Gets full details of ONE agreement by id, including the extracted text of its attached document(s). Use this whenever the user asks about clauses, terms, obligations, or any specific content inside a contract.',
    input_schema: {
      type: 'object',
      properties: { agreementId: { type: 'string' } },
      required: ['agreementId'],
    },
  },
  {
    name: 'get_account_details',
    description: 'Gets full details of ONE account by id, including a summary list of every agreement linked to it.',
    input_schema: {
      type: 'object',
      properties: { accountId: { type: 'string' } },
      required: ['accountId'],
    },
  },
  {
    name: 'render_chart',
    description:
      'Renders an interactive chart directly in the chat, with optional dropdown filters the user can operate themselves (no follow-up message needed to see a different breakdown). Use this for any dashboard/chart/graph/visual-breakdown request — never just describe the numbers in text. Call it AFTER gathering the real data with other tools; pass the raw records straight through (don\'t pre-aggregate), and let the chart do the grouping.',
    input_schema: {
      type: 'object',
      properties: {
        chartType: { type: 'string', enum: ['bar', 'line', 'pie'], description: 'bar for comparing categories, line for a trend over time/ordered buckets, pie for a part-of-whole breakdown' },
        title: { type: 'string', description: 'Short chart title, in the language the user asked in' },
        records: {
          type: 'array',
          description: 'One object per real underlying record (e.g. one per agreement) — every value must come from a tool result, never invented. Include the category field, an optional numeric value field, and any other fields useful as filters.',
          items: { type: 'object' },
        },
        categoryField: { type: 'string', description: 'Name of the field in each record to group by for the chart\'s category/x-axis (e.g. "status", "account", "agreementType").' },
        valueField: { type: 'string', description: 'Optional: name of a numeric field in each record to sum per category (e.g. "durationDays"). Omit to just count records per category.' },
        filterFields: {
          type: 'array',
          items: { type: 'string' },
          description: 'Field names to expose as dropdown filters above the chart (e.g. ["account", "agreementType", "status"]) — pick fields with a small number of distinct values. Omit or leave empty if nothing sensible to filter by.',
        },
      },
      required: ['chartType', 'title', 'records', 'categoryField'],
    },
  },
  {
    name: 'list_tasks',
    description: 'Lists tasks (open by default) with title, type, due date, assignee email, priority and the agreement they belong to.',
    input_schema: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['open', 'done', 'all'], description: 'Default open.' },
        mineOnly: { type: 'boolean', description: 'Only tasks assigned to (or created by, when unassigned) the user asking.' },
      },
      required: [],
    },
  },
  {
    name: 'list_obligations',
    description: 'Lists contractual obligations (who must do what, by when) with their agreement, due date, recurrence and status.',
    input_schema: {
      type: 'object',
      properties: {
        agreementId: { type: 'string', description: 'Only this agreement.' },
        status: { type: 'string', enum: ['open', 'done', 'all'], description: 'Default open.' },
      },
      required: [],
    },
  },
  {
    name: 'create_document',
    description: 'Creates a downloadable Word (.docx) or PDF document in the chat from Markdown content. Use for letters, notices, reports, summaries, memos and drafts.',
    input_schema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Document title, also used as the file name.' },
        format: { type: 'string', enum: ['docx', 'pdf'], description: 'docx = Word (default), pdf = PDF.' },
        content: { type: 'string', description: 'The full document in Markdown.' },
      },
      required: ['title', 'content'],
    },
  },
  {
    name: 'export_table',
    description: 'Creates a downloadable spreadsheet (CSV, opens in Excel) in the chat from rows of real data.',
    input_schema: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        columns: { type: 'array', items: { type: 'string' } },
        rows: { type: 'array', items: { type: 'array', items: {} }, description: 'One array per row, values in the same order as columns.' },
      },
      required: ['title', 'columns', 'rows'],
    },
  },
  {
    name: 'propose_create_task',
    description: 'Prepares a task for the user to confirm. Nothing is created until they click Confirm.',
    input_schema: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        details: { type: 'string' },
        dueDate: { type: 'string', description: 'YYYY-MM-DD' },
        assigneeEmail: { type: 'string', description: 'Email of the person; omit for the user asking.' },
        agreementId: { type: 'string' },
        agreementTitle: { type: 'string', description: 'Shown on the card.' },
        priority: { type: 'string', enum: ['low', 'normal', 'high'] },
        taskType: { type: 'string', enum: ['review', 'approval', 'signature', 'renewal', 'obligation', 'other'] },
      },
      required: ['title'],
    },
  },
  {
    name: 'list_template_fields',
    description: 'Returns the merge fields a template can use (key + label) and the allowed agreement types and subtypes. Call before propose_create_template.',
    input_schema: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'propose_create_template',
    description: 'Prepares a new agreement template (saved to Template build) for the user to confirm. Nothing is saved until they click Confirm.',
    input_schema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Template name, e.g. "Consulting Agreement - UK".' },
        agreementType: { type: 'string', description: 'An existing agreement type, or a new one (then newType: true).' },
        agreementSubtype: { type: 'string' },
        language: { type: 'string', description: 'Language the template is written in, e.g. English, Romanian.' },
        content: { type: 'string', description: 'The full template in Markdown, with merge fields as {{field:KEY}}.' },
        newType: { type: 'boolean', description: 'true when agreementType is not one of the existing types and should be added.' },
        note: { type: 'string', description: 'One short sentence shown on the card, e.g. what you assumed.' },
      },
      required: ['name', 'content'],
    },
  },
  {
    name: 'propose_update_agreement',
    description: 'Prepares a change to one agreement for the user to confirm. Nothing changes until they click Confirm.',
    input_schema: {
      type: 'object',
      properties: {
        agreementId: { type: 'string' },
        agreementTitle: { type: 'string', description: 'Shown on the card.' },
        status: { type: 'string', description: 'New status, e.g. Signed, Activated, Expired.' },
        endDate: { type: 'string', description: 'New end date, YYYY-MM-DD.' },
        autoRenewal: { type: 'boolean' },
        noticePeriodDays: { type: 'integer' },
        reason: { type: 'string', description: 'One short sentence on why, shown on the card.' },
      },
      required: ['agreementId'],
    },
  },
];

serveWithCors(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  // Signed-in, active users only: these call paid AI APIs.
  const auth = await requireWriter(req);
  if ('error' in auth) return jsonResponse({ error: auth.error }, auth.status);
  const limited = await enforceAiLimit(auth, 'ask-ai');
  if (limited) return limited;

  let session: string | null = null;
  try {
    const { messages, sessionId } = await req.json();
    if (!Array.isArray(messages) || messages.length === 0) {
      return jsonResponse({ error: 'messages must be a non-empty array.' }, 400);
    }
    session = typeof sessionId === 'string' ? sessionId : null;

    // A new question (not a tool result coming back) goes in the audit trail.
    const question = userText(messages[messages.length - 1]).trim();
    if (question) await logAi(auth, 'ask-ai', { role: 'user', content: question, sessionId: session });

    const today = new Date().toISOString().slice(0, 10);
    const data = await callAnthropic(Deno.env.get('ANTHROPIC_API_KEY') ?? '', {
      model: ANTHROPIC_MODEL,
      max_tokens: 12000,
      system: SYSTEM_PROMPT.replace('TODAY_PLACEHOLDER', today).replace('USER_PLACEHOLDER', String(auth.user.email || 'unknown')),
      tools: TOOLS,
      messages,
    });

    const usage = { inputTokens: data.usage?.input_tokens ?? 0, outputTokens: data.usage?.output_tokens ?? 0 };
    // deno-lint-ignore no-explicit-any
    const blocks: any[] = Array.isArray(data.content) ? data.content : [];
    if (data.stop_reason === 'tool_use') {
      const steps = blocks
        .filter((b) => b.type === 'tool_use')
        .map((b) => `${b.name}(${JSON.stringify(b.input ?? {}).slice(0, 300)})`)
        .join('\n');
      await logAi(auth, 'ask-ai', { role: 'tool', content: steps, sessionId: session, ...usage });
    } else {
      const answer = blocks.filter((b) => b.type === 'text').map((b) => b.text).join('\n\n');
      await logAi(auth, 'ask-ai', { role: 'assistant', content: answer || '(no answer)', sessionId: session, ...usage });
    }

    return jsonResponse(data);
  } catch (err) {
    console.error('Ask AI error:', err);
    await logAi(auth, 'ask-ai', { role: 'error', content: 'Ask E failed to answer.', sessionId: session });
    return jsonResponse({ error: 'Ask AI failed.' }, 500);
  }
});
