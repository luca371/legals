import { useEffect, useRef, useState } from 'react';
import { useConfirm } from '../components/ConfirmProvider';
import mammoth from 'mammoth';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  LineChart,
  Line,
  PieChart,
  Pie,
  Cell,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
} from 'recharts';
import {
  listAccounts,
  listAgreements,
  listAgreementsByAccount,
  getAgreement,
  getAccount,
  listAskAiConversations,
  getAskAiConversation,
  saveAskAiConversation,
  deleteAskAiConversation,
  linkAskAiConversations,
  unlinkAskAiConversations,
  listTasks,
  listAllObligations,
  createTasks,
  updateAgreement,
  getCurrentUser,
  saveTemplate,
  getBuiltInFieldConfigs,
  updateBuiltInFieldConfig,
} from '../supabase';
import { buildFieldGroups } from './TemplateBuildScreen';
import { markdownToHtml } from '../exportUtils';
import { downloadWord, downloadPdf, downloadCsv } from '../exportUtils';
import { sendToClaudeWithTools } from '../askAiApi';
import { semanticSearch } from '../embeddingsApi';
import './AskAIScreen.css';
import { sanitizeDocumentHtml } from '../sanitizeHtml';

const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const MAX_DOC_CHARS = 15000; 
const MAX_TOOL_ROUNDS = 8;

// The empty screen: what Ask E can do, with an example of each.
const CAPABILITIES = [
  {
    key: 'ask',
    title: 'Ask anything',
    text: 'Accounts, agreements, clauses, tasks and obligations.',
    prompts: ['Which agreements expire in the next 90 days?', 'What does our NDA with Thames say about confidentiality?'],
  },
  {
    key: 'docs',
    title: 'Create documents',
    text: 'Letters, notices, reports and summaries in Word or PDF.',
    prompts: ['Write a non-renewal notice for our latest agreement, in Word.', 'Make a PDF report of all active agreements by account.'],
  },
  {
    key: 'actions',
    title: 'Take actions',
    text: 'Create tasks and update agreements. You confirm each one.',
    prompts: ['Create a task for me to review every agreement ending this quarter.', 'What do I have to do this week?'],
  },
  {
    key: 'charts',
    title: 'Charts and exports',
    text: 'Dashboards in the chat, tables you can open in Excel.',
    prompts: ['Chart our agreements by status.', 'Export all agreements with their end dates to Excel.'],
  },
];

const QUICK_PROMPTS = [
  { label: 'My week', prompt: 'What do I have to do this week? Include my open tasks and any obligations or notice deadlines coming up.' },
  { label: 'Expiring soon', prompt: 'Which agreements end or reach their notice deadline in the next 60 days?' },
  { label: 'Portfolio report (PDF)', prompt: 'Make a PDF report of our agreement portfolio: totals by status and type, what expires in the next 90 days, and overdue obligations.' },
  { label: 'Export to Excel', prompt: 'Export all agreements with account, type, status, start and end date to Excel.' },
];

const CAPABILITY_ICONS = {
  ask: <path d="M4.5 5.5h15v10h-8l-4 3.5v-3.5h-3z" />,
  docs: <><path d="M6 3.5h8l4 4v13H6z" /><path d="M14 3.5v4h4M9 12h6M9 15.5h6" /></>,
  actions: <><circle cx="12" cy="12" r="8.5" /><path d="M8.5 12.2l2.4 2.4 4.6-4.8" /></>,
  charts: <><path d="M4 20V10M10 20V4M16 20v-7M21 20H3" /></>,
};

const Icon = ({ children }) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {children}
  </svg>
);

const MARKDOWN_COMPONENTS = {
  table: ({ children }) => (
    <div className="ask__markdown-table-wrap">
      <table>{children}</table>
    </div>
  ),
};

const CHART_COLORS = ['#0071e3', '#5e5ce6', '#00b8a9', '#f6a723', '#ef5b5b', '#8e5cf7', '#2fb67c', '#ff8fa3'];
const ALL_FILTER_VALUE = '__all__';

// Groups `records` by `categoryField`, summing `valueField` per group (or
// counting records when there's no valueField) — pure client-side
// aggregation, so changing a filter never needs another AI round-trip.
function aggregateRecords(records, categoryField, valueField) {
  const totals = new Map();
  records.forEach((r) => {
    const key = r[categoryField] ?? 'Unspecified';
    const amount = valueField ? Number(r[valueField]) || 0 : 1;
    totals.set(key, (totals.get(key) || 0) + amount);
  });
  return Array.from(totals, ([name, value]) => ({ name: String(name), value }));
}

function ChartBubble({ chart }) {
  const isRecordsMode = Array.isArray(chart?.records);
  const filterFields = isRecordsMode ? (chart.filterFields || []) : [];
  const [activeFilters, setActiveFilters] = useState({});

  if (!chart) return null;

  let data;
  if (isRecordsMode) {
    const filtered = chart.records.filter((r) =>
      filterFields.every((f) => !activeFilters[f] || activeFilters[f] === ALL_FILTER_VALUE || r[f] === activeFilters[f])
    );
    data = aggregateRecords(filtered, chart.categoryField, chart.valueField);
  } else {
    data = Array.isArray(chart.data) ? chart.data : [];
  }
  if (data.length === 0) return null;

  const filterOptions = (field) => [...new Set(chart.records.map((r) => r[field]).filter((v) => v !== undefined && v !== null))];

  return (
    <div className="ask__chart">
      <p className="ask__chart-title">{chart.title}</p>
      {filterFields.length > 0 && (
        <div className="ask__chart-filters">
          {filterFields.map((field) => (
            <select
              key={field}
              className="ask__chart-filter"
              value={activeFilters[field] || ALL_FILTER_VALUE}
              onChange={(e) => setActiveFilters((prev) => ({ ...prev, [field]: e.target.value }))}
            >
              <option value={ALL_FILTER_VALUE}>All {field}</option>
              {filterOptions(field).map((v) => <option key={v} value={v}>{v}</option>)}
            </select>
          ))}
        </div>
      )}
      <ResponsiveContainer width="100%" height={240}>
        {chart.chartType === 'line' ? (
          <LineChart data={data} margin={{ top: 8, right: 16, left: -12, bottom: 0 }}>
            <CartesianGrid strokeDasharray="3 3" stroke="#e8e8ed" />
            <XAxis dataKey="name" tick={{ fontSize: 11, fill: '#6e6e73' }} />
            <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: '#6e6e73' }} />
            <Tooltip contentStyle={{ borderRadius: 10, border: '1px solid rgba(0, 0, 0, 0.08)', fontSize: 12 }} />
            <Line type="monotone" dataKey="value" stroke="#0071e3" strokeWidth={2.5} dot={{ r: 3 }} />
          </LineChart>
        ) : chart.chartType === 'pie' ? (
          <PieChart>
            <Pie data={data} dataKey="value" nameKey="name" innerRadius={50} outerRadius={80} paddingAngle={2}>
              {data.map((entry, index) => <Cell key={entry.name} fill={CHART_COLORS[index % CHART_COLORS.length]} />)}
            </Pie>
            <Tooltip contentStyle={{ borderRadius: 10, border: '1px solid rgba(0, 0, 0, 0.08)', fontSize: 12 }} />
          </PieChart>
        ) : (
          <BarChart data={data} margin={{ top: 8, right: 8, left: -16, bottom: 0 }}>
            <CartesianGrid strokeDasharray="3 3" stroke="#e8e8ed" />
            <XAxis dataKey="name" tick={{ fontSize: 11, fill: '#6e6e73' }} interval={0} angle={-20} textAnchor="end" height={50} />
            <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: '#6e6e73' }} />
            <Tooltip contentStyle={{ borderRadius: 10, border: '1px solid rgba(0, 0, 0, 0.08)', fontSize: 12 }} />
            <Bar dataKey="value" radius={[6, 6, 0, 0]}>
              {data.map((entry, index) => <Cell key={entry.name} fill={CHART_COLORS[index % CHART_COLORS.length]} />)}
            </Bar>
          </BarChart>
        )}
      </ResponsiveContainer>
    </div>
  );
}


// A Word or PDF document Ask E wrote, with its download buttons.
function DocumentCard({ doc }) {
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [open, setOpen] = useState(false);
  const run = async (kind) => {
    setBusy(kind);
    setError('');
    try {
      if (kind === 'pdf') await downloadPdf(doc.title, doc.content);
      else await downloadWord(doc.title, doc.content);
    } catch (err) {
      console.error('Download failed:', err);
      setError('Could not create the file. Try again.');
    } finally {
      setBusy('');
    }
  };
  const primary = doc.format === 'pdf' ? 'pdf' : 'docx';
  return (
    <div className="ask__artifact">
      <div className="ask__artifact-head">
        <span className={`ask__file-icon ask__file-icon--${primary}`}>{primary === 'pdf' ? 'PDF' : 'DOC'}</span>
        <div className="ask__artifact-text">
          <span className="ask__artifact-title">{doc.title}</span>
          <span className="ask__artifact-sub">{primary === 'pdf' ? 'PDF document' : 'Word document'} · {doc.content.split(/\s+/).filter(Boolean).length} words</span>
        </div>
      </div>
      {open && (
        <div className="ask__artifact-preview ask__markdown">
          <ReactMarkdown remarkPlugins={[remarkGfm]} components={MARKDOWN_COMPONENTS}>{doc.content}</ReactMarkdown>
        </div>
      )}
      {error && <p className="ask__artifact-error">{error}</p>}
      <div className="ask__artifact-actions">
        <button type="button" className="ask__artifact-btn ask__artifact-btn--primary" onClick={() => run(primary)} disabled={!!busy}>
          {busy === primary ? 'Preparing…' : `Download ${primary === 'pdf' ? 'PDF' : 'Word'}`}
        </button>
        <button type="button" className="ask__artifact-btn" onClick={() => run(primary === 'pdf' ? 'docx' : 'pdf')} disabled={!!busy}>
          {busy && busy !== primary ? 'Preparing…' : primary === 'pdf' ? 'Word' : 'PDF'}
        </button>
        <button type="button" className="ask__artifact-btn ask__artifact-btn--ghost" onClick={() => setOpen((v) => !v)}>
          {open ? 'Hide preview' : 'Preview'}
        </button>
      </div>
    </div>
  );
}

function TableCard({ table }) {
  const preview = table.rows.slice(0, 5);
  return (
    <div className="ask__artifact">
      <div className="ask__artifact-head">
        <span className="ask__file-icon ask__file-icon--xls">XLS</span>
        <div className="ask__artifact-text">
          <span className="ask__artifact-title">{table.title}</span>
          <span className="ask__artifact-sub">{table.rows.length} row{table.rows.length === 1 ? '' : 's'} · {table.columns.length} columns · opens in Excel</span>
        </div>
      </div>
      {preview.length > 0 && (
        <div className="ask__markdown-table-wrap ask__artifact-table">
          <table>
            <thead><tr>{table.columns.map((c) => <th key={c}>{c}</th>)}</tr></thead>
            <tbody>
              {preview.map((r, i) => (
                <tr key={i}>{(Array.isArray(r) ? r : []).map((v, j) => <td key={j}>{String(v ?? '')}</td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {table.rows.length > preview.length && <p className="ask__artifact-sub">and {table.rows.length - preview.length} more in the file</p>}
      <div className="ask__artifact-actions">
        <button type="button" className="ask__artifact-btn ask__artifact-btn--primary" onClick={() => downloadCsv(table.title, table.columns, table.rows)}>
          Download for Excel
        </button>
      </div>
    </div>
  );
}

// Markdown with {{field:KEY}} merge fields -> Template build HTML, where each
// field is a placeholder chip the agreement generator fills in.
async function templateHtmlFromMarkdown(markdown) {
  const { directFields, lookupGroups } = await buildFieldGroups();
  const labels = new Map([...directFields, ...lookupGroups.flatMap((g) => g.fields)].map((f) => [f.placeholder, f.label]));
  const tokens = [];
  const marked = String(markdown || '').replace(/\{\{\s*field:([^}]+?)\s*\}\}/g, (_, key) => {
    tokens.push(key.trim());
    return `@@FIELD${tokens.length - 1}@@`;
  });
  const escape = (v) => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const html = markdownToHtml(marked).replace(/@@FIELD(\d+)@@/g, (_, i) => {
    const key = tokens[Number(i)];
    if (!labels.has(key)) return `[${escape(key)}]`;
    return `<span class="tpl-placeholder" contenteditable="false" data-field="${escape(key)}">{{${escape(labels.get(key))}}}</span>`;
  });
  const used = [...new Set(tokens.filter((k) => labels.has(k)).map((k) => labels.get(k)))];
  return { html, fieldsUsed: used };
}

// Shows {{field:KEY}} with the field's label (as in Template build) in the
// card's preview.
const previewTemplate = (md, labels) =>
  String(md || '').replace(/\{\{\s*field:([^}]+?)\s*\}\}/g, (_, k) => `**[${labels?.get(k.trim()) || k.trim()}]**`);

const AGREEMENT_CHANGE_LABELS = { status: 'Status', endDate: 'End date', autoRenewal: 'Auto-renewal', noticePeriodDays: 'Notice period (days)' };

// Something Ask E prepared; nothing happens until the user confirms.
function ActionCard({ action, onConfirm, onCancel }) {
  const i = action.input || {};
  const isTask = action.kind === 'task';
  const isTemplate = action.kind === 'template';
  const [showPreview, setShowPreview] = useState(false);
  const [fieldLabels, setFieldLabels] = useState(null);
  useEffect(() => {
    if (!isTemplate || !showPreview || fieldLabels) return;
    buildFieldGroups()
      .then(({ directFields, lookupGroups }) =>
        setFieldLabels(new Map([...directFields, ...lookupGroups.flatMap((g) => g.fields)].map((f) => [f.placeholder, f.label])))
      )
      .catch(() => setFieldLabels(new Map()));
  }, [isTemplate, showPreview, fieldLabels]);
  const lines = isTemplate
    ? [
        ['Template', i.name],
        i.agreementType && ['Type', `${[i.agreementType, i.agreementSubtype].filter(Boolean).join(' / ')}${i.newType ? ' (new type)' : ''}`],
        i.language && ['Language', i.language],
        ['Merge fields', String((String(i.content || '').match(/\{\{\s*field:/g) || []).length)],
        i.note && ['Note', i.note],
      ]
    : isTask
    ? [
        ['Task', i.title],
        i.dueDate && ['Due', i.dueDate],
        ['For', i.assigneeEmail || 'You'],
        i.agreementTitle && ['Agreement', i.agreementTitle],
        i.priority && i.priority !== 'normal' && ['Priority', i.priority],
        i.details && ['Details', i.details],
      ]
    : [
        ['Agreement', i.agreementTitle || i.agreementId],
        ...Object.keys(AGREEMENT_CHANGE_LABELS)
          .filter((k) => i[k] !== undefined && i[k] !== null && i[k] !== '')
          .map((k) => [AGREEMENT_CHANGE_LABELS[k], typeof i[k] === 'boolean' ? (i[k] ? 'On' : 'Off') : String(i[k])]),
        i.reason && ['Why', i.reason],
      ];
  return (
    <div className={`ask__action ask__action--${action.state}`}>
      <div className="ask__action-head">
        <span className="ask__action-icon"><Icon>{isTask ? CAPABILITY_ICONS.actions : CAPABILITY_ICONS.docs}</Icon></span>
        <span className="ask__action-title">{isTemplate ? 'Create template' : isTask ? 'Create task' : 'Update agreement'}</span>
        <span className={`ask__action-state ask__action-state--${action.state}`}>
          {action.state === 'pending' ? 'Waiting for you' : action.state === 'running' ? 'Working…' : action.state === 'done' ? 'Done' : action.state === 'cancelled' ? 'Cancelled' : 'Failed'}
        </span>
      </div>
      <dl className="ask__action-list">
        {lines.filter(Boolean).map(([k, v]) => (
          <div key={k} className="ask__action-row"><dt>{k}</dt><dd>{v}</dd></div>
        ))}
      </dl>
      {isTemplate && showPreview && (
        <div className="ask__artifact-preview ask__markdown">
          <ReactMarkdown remarkPlugins={[remarkGfm]} components={MARKDOWN_COMPONENTS}>{previewTemplate(i.content, fieldLabels)}</ReactMarkdown>
        </div>
      )}
      {isTemplate && (
        <button type="button" className="ask__artifact-btn ask__artifact-btn--ghost ask__action-preview-btn" onClick={() => setShowPreview((v) => !v)}>
          {showPreview ? 'Hide the template' : 'Read the template'}
        </button>
      )}
      {action.state === 'error' && <p className="ask__artifact-error">{action.error || 'Could not do it.'}</p>}
      {action.state === 'done' && action.link && (
        <a className="ask__action-link" href={action.link}>Open</a>
      )}
      {(action.state === 'pending' || action.state === 'error') && (
        <div className="ask__artifact-actions">
          <button type="button" className="ask__artifact-btn ask__artifact-btn--primary" onClick={onConfirm}>Confirm</button>
          <button type="button" className="ask__artifact-btn ask__artifact-btn--ghost" onClick={onCancel}>Cancel</button>
        </div>
      )}
    </div>
  );
}

// Copy / Word / PDF under an answer.
function AnswerTools({ text }) {
  const [state, setState] = useState('');
  const title = (text.match(/^#+\s*(.+)$/m)?.[1] || text.split('\n').find((l) => l.trim()) || 'Ask E answer').replace(/[*_`#]/g, '').slice(0, 60);
  const run = async (kind) => {
    setState(kind);
    try {
      if (kind === 'copy') {
        await navigator.clipboard.writeText(text);
        setState('copied');
        setTimeout(() => setState(''), 1500);
        return;
      }
      if (kind === 'word') await downloadWord(title, text);
      else await downloadPdf(title, text);
    } catch (err) {
      console.error('Answer export failed:', err);
    }
    setState('');
  };
  return (
    <div className="ask__answer-tools">
      <button type="button" onClick={() => run('copy')} disabled={!!state && state !== 'copied'}>{state === 'copied' ? 'Copied' : 'Copy'}</button>
      <button type="button" onClick={() => run('word')} disabled={!!state}>{state === 'word' ? 'Preparing…' : 'Word'}</button>
      <button type="button" onClick={() => run('pdf')} disabled={!!state}>{state === 'pdf' ? 'Preparing…' : 'PDF'}</button>
    </div>
  );
}

function uid() {
  return Math.random().toString(36).slice(2);
}

function deriveTitle(question) {
  const trimmed = question.trim().replace(/\s+/g, ' ');
  return trimmed.length > 60 ? `${trimmed.slice(0, 60)}…` : trimmed;
}

function formatRelativeTime(isoString) {
  if (!isoString) return '';
  const diffMs = Date.now() - new Date(isoString).getTime();
  const diffMin = Math.round(diffMs / 60000);
  if (diffMin < 1) return 'just now';
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.round(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.round(diffHr / 24);
  if (diffDay < 30) return `${diffDay}d ago`;
  return new Date(isoString).toLocaleDateString();
}

function base64ToArrayBuffer(base64) {
  const byteChars = atob(base64);
  const bytes = new Uint8Array(byteChars.length);
  for (let i = 0; i < byteChars.length; i++) bytes[i] = byteChars.charCodeAt(i);
  return bytes.buffer;
}

async function extractAttachmentText(attachment) {
  if (!attachment) return '';
  if (attachment.sourceHtml) {
    const div = document.createElement('div');
    div.innerHTML = sanitizeDocumentHtml(attachment.sourceHtml);
    return (div.innerText || div.textContent || '').trim();
  }
  if (attachment.dataBase64 && attachment.mimeType === DOCX_MIME) {
    try {
      const arrayBuffer = base64ToArrayBuffer(attachment.dataBase64);
      const result = await mammoth.extractRawText({ arrayBuffer });
      return (result.value || '').trim();
    } catch (err) {
      console.error('Failed to extract attachment text:', err);
      return '';
    }
  }
  return '';
}

async function executeTool(name, input = {}) {
  try {
    switch (name) {
      case 'list_accounts': {
        const accounts = await listAccounts();
        return accounts.map((a) => ({ id: a.id, name: a.name, type: a.type, country: a.country }));
      }
      case 'list_agreements': {
        let agreements = await listAgreements();
        if (input.accountName) {
          const q = input.accountName.toLowerCase();
          agreements = agreements.filter((a) => (a.accountName || '').toLowerCase().includes(q));
        }
        if (input.titleContains) {
          const q = input.titleContains.toLowerCase();
          agreements = agreements.filter((a) => (a.title || '').toLowerCase().includes(q));
        }
        if (input.status) {
          agreements = agreements.filter((a) => a.status === input.status);
        }
        if (input.agreementType) {
          agreements = agreements.filter((a) => a.agreementType === input.agreementType);
        }
        return agreements.map((a) => ({
          id: a.id,
          title: a.title,
          accountName: a.accountName,
          agreementType: a.agreementType,
          agreementSubtype: a.agreementSubtype,
          status: a.status,
          effectiveDate: a.effectiveDate,
          endDate: a.endDate,
          noticeDeadline: a.noticeDeadline,
          autoRenewal: a.autoRenewal,
          createdBy: a.createdBy,
          createdAt: a.createdAt,
        }));
      }
      case 'list_tasks': {
        const rows = await listTasks({ status: input.status || 'open' });
        let mine = rows;
        if (input.mineOnly) {
          const me = ((await getCurrentUser())?.email || '').toLowerCase();
          mine = rows.filter((t) => (t.assigneeEmail || t.createdBy || '').toLowerCase() === me);
        }
        return mine.slice(0, 200).map((t) => ({
          id: t.id,
          title: t.title,
          type: t.taskType,
          status: t.status,
          dueDate: t.dueDate,
          priority: t.priority,
          assignee: t.assigneeEmail || `${t.createdBy} (creator)`,
          agreementId: t.agreementId,
          agreementTitle: t.agreementTitle,
        }));
      }
      case 'list_obligations': {
        const rows = await listAllObligations({ status: input.status || 'open', agreementId: input.agreementId });
        return rows.slice(0, 200).map((o) => ({
          id: o.id,
          description: o.description,
          responsibleParty: o.responsibleParty,
          dueDate: o.dueDate,
          recurrence: o.recurrence,
          status: o.status,
          agreementId: o.agreementId,
          agreementTitle: o.agreementTitle,
          accountName: o.accountName,
        }));
      }
      case 'list_template_fields': {
        const [{ directFields, lookupGroups }, config] = await Promise.all([buildFieldGroups(), getBuiltInFieldConfigs('agreement')]);
        return {
          fields: [...directFields, ...lookupGroups.flatMap((g) => g.fields)].map((f) => ({ key: f.placeholder, label: f.label })),
          agreementTypes: config.agreementType || [],
          agreementSubtypes: config.agreementSubtype || [],
          note: 'builtin_account = the first party (Account 1), builtin_account2 = the second party (Account 2).',
        };
      }
      case 'create_document':
      case 'export_table':
        return { ok: true, shownToUser: 'The file is ready in the chat with a download button.' };
      case 'propose_create_task':
      case 'propose_update_agreement':
      case 'propose_create_template':
        return { ok: true, proposed: true, note: 'Shown to the user as a card. It is NOT done until the user clicks Confirm.' };
      case 'search_agreements_semantic': {
        if (!input.query) return { error: 'query is required.' };
        try {
          return await semanticSearch(input.query, 'agreement');
        } catch (err) {
          return { error: err.message || 'Semantic search failed.', hint: 'This agreement may not be indexed yet - try list_agreements instead, or ask the user to run Reindex from Settings.' };
        }
      }
      case 'get_agreement_details': {
        const agreement = await getAgreement(input.agreementId);
        if (!agreement) return { error: 'Agreement not found.' };
        const documents = await Promise.all(
          (agreement.attachments || []).map(async (att) => ({
            name: att.name,
            text: (await extractAttachmentText(att)).slice(0, MAX_DOC_CHARS),
          }))
        );
        return {
          id: agreement.id,
          title: agreement.title,
          accountName: agreement.accountName,
          agreementType: agreement.agreementType,
          agreementSubtype: agreement.agreementSubtype,
          status: agreement.status,
          effectiveDate: agreement.effectiveDate,
          endDate: agreement.endDate,
          createdBy: agreement.createdBy,
          createdAt: agreement.createdAt,
          customFields: agreement.customFields || {},
          documents,
        };
      }
      case 'get_account_details': {
        const account = await getAccount(input.accountId);
        if (!account) return { error: 'Account not found.' };
        const agreements = await listAgreementsByAccount(input.accountId);
        return {
          ...account,
          agreements: agreements.map((a) => ({ id: a.id, title: a.title, status: a.status, agreementType: a.agreementType })),
        };
      }
      case 'render_chart':
        // Rendering itself happens client-side in runConversationTurn (it
        // needs to hand the spec back to the chat bubble, not just to the
        // API history) - this just acknowledges the call to Claude.
        return { ok: true, renderedToUser: true };
      default:
        return { error: `Unknown tool: ${name}` };
    }
  } catch (err) {
    console.error(`Tool "${name}" failed:`, err);
    return { error: err.message || 'Tool execution failed.' };
  }
}

function describeTools(blocks) {
  const labels = blocks.map((b) => {
    switch (b.name) {
      case 'list_accounts': return 'looking up accounts';
      case 'list_agreements': return 'searching agreements';
      case 'search_agreements_semantic': return 'searching by meaning';
      case 'get_agreement_details': return 'reading a contract';
      case 'get_account_details': return 'looking up an account';
      case 'render_chart': return 'building the chart';
      case 'list_tasks': return 'checking tasks';
      case 'list_obligations': return 'checking obligations';
      case 'create_document': return 'writing the document';
      case 'export_table': return 'preparing the spreadsheet';
      case 'propose_create_task': return 'preparing a task';
      case 'propose_update_agreement': return 'preparing a change';
      case 'list_template_fields': return 'checking the template fields';
      case 'propose_create_template': return 'writing the template';
      default: return 'looking something up';
    }
  });
  return `${labels.join(', ')}…`;
}

async function runConversationTurn(startMessages, onStatus, sessionId) {
  let messages = startMessages;
  let chart = null;
  const artifacts = [];
  for (let round = 0; round < MAX_TOOL_ROUNDS; round += 1) {
    onStatus(round === 0 ? 'Thinking…' : 'Thinking some more…');
    const response = await sendToClaudeWithTools(messages, sessionId);
    messages = [...messages, { role: 'assistant', content: response.content }];

    if (response.stop_reason === 'tool_use') {
      const toolBlocks = response.content.filter((b) => b.type === 'tool_use');
      onStatus(describeTools(toolBlocks));
      const chartBlock = toolBlocks.find((b) => b.name === 'render_chart');
      if (chartBlock) chart = chartBlock.input;
      toolBlocks.forEach((b) => {
        if (b.name === 'create_document') {
          artifacts.push({ id: b.id, type: 'document', title: b.input?.title || 'Document', format: b.input?.format === 'pdf' ? 'pdf' : 'docx', content: String(b.input?.content || '') });
        } else if (b.name === 'export_table') {
          artifacts.push({ id: b.id, type: 'table', title: b.input?.title || 'Table', columns: b.input?.columns || [], rows: Array.isArray(b.input?.rows) ? b.input.rows : [] });
        } else if (b.name === 'propose_create_task' || b.name === 'propose_update_agreement' || b.name === 'propose_create_template') {
          const kind = b.name === 'propose_create_task' ? 'task' : b.name === 'propose_create_template' ? 'template' : 'agreement';
          artifacts.push({ id: b.id, type: 'action', kind, input: b.input || {}, state: 'pending' });
        }
      });
      const results = await Promise.all(
        toolBlocks.map(async (b) => ({
          type: 'tool_result',
          tool_use_id: b.id,
          content: JSON.stringify(await executeTool(b.name, b.input)),
        }))
      );
      messages = [...messages, { role: 'user', content: results }];
      continue;
    }

    const text = response.content
      .filter((b) => b.type === 'text')
      .map((b) => b.text)
      .join('\n\n');
    return { text: text || (artifacts.length ? 'Done, see below.' : "I couldn't come up with an answer for that."), messages, chart, artifacts };
  }
  return { text: 'This question needs more lookups than usual - try being more specific.', messages, artifacts };
}

function AskAIScreen() {
  const confirm = useConfirm();
  const [chatLog, setChatLog] = useState([]);
  const [history, setHistory] = useState([]);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [statusText, setStatusText] = useState('');
  const scrollRef = useRef(null);
  const chatLogRef = useRef(chatLog);
  chatLogRef.current = chatLog;

  const [conversationId, setConversationId] = useState(null);
  // Groups this chat's turns in the AI audit trail (a reopened conversation
  // continues under its own id).
  const sessionRef = useRef(`s-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  const [conversationTitle, setConversationTitle] = useState('');
  const [conversations, setConversations] = useState([]);
  const [loadingConversations, setLoadingConversations] = useState(true);
  const [showHistory, setShowHistory] = useState(false);
  const [loadingConversation, setLoadingConversation] = useState(false);

  const [linkedIds, setLinkedIds] = useState([]);
  const [showLinkPicker, setShowLinkPicker] = useState(false);
  const [linking, setLinking] = useState(false);

  const loadConversations = async () => {
    setLoadingConversations(true);
    try {
      setConversations(await listAskAiConversations());
    } catch (err) {
      console.error('Failed to load Ask AI history:', err);
    } finally {
      setLoadingConversations(false);
    }
  };

  useEffect(() => {
    loadConversations();
  }, []);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' });
  }, [chatLog, statusText]);

  const handleSend = async (overrideText) => {
    const question = (overrideText ?? input).trim();
    if (!question || sending) return;
    setInput('');
    const nextChatLog = [...chatLog, { id: uid(), role: 'user', text: question }];
    setChatLog(nextChatLog);
    setSending(true);
    setStatusText('Thinking…');
    try {
      const startMessages = [...history, { role: 'user', content: question }];
      const { text, messages, chart, artifacts } = await runConversationTurn(startMessages, setStatusText, sessionRef.current);
      setHistory(messages);
      const finalChatLog = [...nextChatLog, { id: uid(), role: 'assistant', text, chart: chart || null, artifacts: artifacts || [] }];
      setChatLog(finalChatLog);

      const title = conversationTitle || deriveTitle(question);
      if (!conversationTitle) setConversationTitle(title);
      try {
        const savedId = await saveAskAiConversation({
          id: conversationId,
          title,
          chatLog: finalChatLog,
          history: messages,
        });
        if (!conversationId) setConversationId(savedId);
        loadConversations();
      } catch (err) {
        console.warn('Could not save conversation history:', err);
      }
    } catch (err) {
      console.error('Ask AI failed:', err);
      setChatLog((prev) => [
        ...prev,
        { id: uid(), role: 'assistant', text: `Sorry, something went wrong: ${err.message}` },
      ]);
    } finally {
      setSending(false);
      setStatusText('');
    }
  };

  // Runs (or drops) an action Ask E prepared, then saves the conversation so
  // the card keeps its outcome.
  const updateArtifact = (msgId, artifactId, patch) => {
    const next = chatLogRef.current.map((m) =>
      m.id === msgId ? { ...m, artifacts: (m.artifacts || []).map((a) => (a.id === artifactId ? { ...a, ...patch } : a)) } : m
    );
    chatLogRef.current = next;
    setChatLog(next);
    if (conversationId && patch.state !== 'running') {
      saveAskAiConversation({ id: conversationId, title: conversationTitle, chatLog: next, history }).catch((err) =>
        console.warn('Could not save the action result:', err)
      );
    }
  };

  const handleConfirmAction = async (msgId, action) => {
    updateArtifact(msgId, action.id, { state: 'running' });
    const i = action.input || {};
    try {
      if (action.kind === 'task') {
        let accountId = null;
        if (i.agreementId) accountId = (await getAgreement(i.agreementId))?.accountId || null;
        const [created] = await createTasks([{
          title: String(i.title || 'Task').slice(0, 200),
          details: i.details || '',
          taskType: i.taskType || 'other',
          dueDate: /^\d{4}-\d{2}-\d{2}$/.test(i.dueDate || '') ? i.dueDate : '',
          assigneeEmail: /^\S+@\S+\.\S+$/.test(i.assigneeEmail || '') ? i.assigneeEmail : '',
          agreementId: i.agreementId || '',
          accountId,
          priority: ['low', 'normal', 'high'].includes(i.priority) ? i.priority : 'normal',
        }], 'agent');
        updateArtifact(msgId, action.id, { state: 'done', link: `/dashboard/tasks?task=${created.id}` });
      } else if (action.kind === 'template') {
        const { html, fieldsUsed } = await templateHtmlFromMarkdown(i.content);
        if (!String(i.name || '').trim() || !html.trim()) throw new Error('The template is empty.');
        // A type the organization does not have yet joins its list of types
        // (admins only; for others the template still keeps the type).
        const type = String(i.agreementType || '').trim();
        if (type) {
          try {
            const config = await getBuiltInFieldConfigs('agreement');
            const types = config.agreementType || [];
            if (!types.some((t) => t.toLowerCase() === type.toLowerCase())) {
              await updateBuiltInFieldConfig('agreement', 'agreementType', [...types, type]);
            }
          } catch (err) {
            console.warn('Could not add the new agreement type:', err);
          }
        }
        await saveTemplate({
          name: String(i.name).trim().slice(0, 200),
          agreementType: i.agreementType || '',
          agreementSubtype: i.agreementSubtype || '',
          language: i.language || 'English',
          contentHtml: html,
          fieldsUsed,
        });
        updateArtifact(msgId, action.id, { state: 'done', link: '/dashboard/templates' });
      } else {
        const updates = {};
        if (i.status) updates.status = i.status;
        if (/^\d{4}-\d{2}-\d{2}$/.test(i.endDate || '')) updates.endDate = i.endDate;
        if (typeof i.autoRenewal === 'boolean') updates.autoRenewal = i.autoRenewal;
        if (Number.isInteger(i.noticePeriodDays) && i.noticePeriodDays >= 0) updates.noticePeriodDays = i.noticePeriodDays;
        if (!i.agreementId || !Object.keys(updates).length) throw new Error('Nothing to change.');
        await updateAgreement(i.agreementId, updates);
        updateArtifact(msgId, action.id, { state: 'done', link: `/dashboard/agreements/${i.agreementId}` });
      }
    } catch (err) {
      console.error('Ask E action failed:', err);
      updateArtifact(msgId, action.id, { state: 'error', error: err.message || 'Could not do it.' });
    }
  };

  const handleKeyDown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  const handleNewConversation = () => {
    setChatLog([]);
    setHistory([]);
    setConversationId(null);
    setConversationTitle('');
    setShowHistory(false);
    setLinkedIds([]);
    sessionRef.current = `s-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  };

  const handleOpenConversation = async (id) => {
    setLoadingConversation(true);
    setShowHistory(false);
    try {
      const conv = await getAskAiConversation(id);
      setChatLog(conv.chatLog);
      setHistory(conv.history);
      setConversationId(conv.id);
      sessionRef.current = conv.id;
      setConversationTitle(conv.title);
      setLinkedIds(conv.linkedIds);
    } catch (err) {
      console.error('Failed to load conversation:', err);
    } finally {
      setLoadingConversation(false);
    }
  };

  const handleDeleteConversation = async (id, e) => {
    e.stopPropagation();
    if (!(await confirm({ title: 'Delete conversation', message: "This conversation will be permanently deleted. This can't be undone.", confirmLabel: 'Delete', danger: true }))) return;
    try {
      await deleteAskAiConversation(id);
      setConversations((prev) => prev.filter((c) => c.id !== id));
      if (id === conversationId) handleNewConversation();
      else setLinkedIds((prev) => prev.filter((linkedId) => linkedId !== id));
    } catch (err) {
      console.error('Failed to delete conversation:', err);
      alert('Could not delete this conversation. Please try again.');
    }
  };

  const handleLinkConversation = async (targetId) => {
    if (!conversationId) return;
    setLinking(true);
    try {
      await linkAskAiConversations(conversationId, targetId);
      setLinkedIds((prev) => [...new Set([...prev, targetId])]);
      setShowLinkPicker(false);
    } catch (err) {
      console.error('Failed to link conversations:', err);
      alert('Could not link these conversations. Please try again.');
    } finally {
      setLinking(false);
    }
  };

  const handleUnlinkConversation = async (targetId) => {
    if (!conversationId) return;
    try {
      await unlinkAskAiConversations(conversationId, targetId);
      setLinkedIds((prev) => prev.filter((id) => id !== targetId));
    } catch (err) {
      console.error('Failed to unlink conversations:', err);
      alert('Could not unlink these conversations. Please try again.');
    }
  };

  return (
    <div className="ask">
      <div className="ask__header">
        <div>
          <p className="ask__subtitle">Ask about any account, agreement, or contract clause across the organization.</p>
          <p className="ask__disclaimer">By using this tool, you're interacting with our AI system - answers can be wrong, always verify anything important.</p>
        </div>
        <div className="ask__header-actions">
          <div className="ask__history-wrap">
            <button type="button" className="ask__new-btn" onClick={() => setShowHistory((v) => !v)}>
              History{conversations.length > 0 ? ` (${conversations.length})` : ''}
            </button>
            {showHistory && (
              <div className="ask__history-panel">
                {loadingConversations ? (
                  <p className="ask__history-empty">Loading…</p>
                ) : conversations.length === 0 ? (
                  <p className="ask__history-empty">No past conversations yet.</p>
                ) : (
                  conversations.map((c) => (
                    <div
                      key={c.id}
                      className={`ask__history-item ${c.id === conversationId ? 'ask__history-item--active' : ''}`}
                      onClick={() => handleOpenConversation(c.id)}
                    >
                      <div className="ask__history-item-info">
                        <span className="ask__history-item-title">{c.title || 'Untitled'}</span>
                        <span className="ask__history-item-time">{formatRelativeTime(c.updatedAt)}</span>
                      </div>
                      <button
                        type="button"
                        className="ask__history-item-delete"
                        onClick={(e) => handleDeleteConversation(c.id, e)}
                        aria-label="Delete conversation"
                      >
                        ✕
                      </button>
                    </div>
                  ))
                )}
              </div>
            )}
          </div>
          {chatLog.length > 0 && (
            <button type="button" className="ask__new-btn" onClick={handleNewConversation}>
              New conversation
            </button>
          )}
        </div>
      </div>

      {conversationId && (
        <div className="ask__linked-row">
          <span className="ask__linked-label">Linked chats:</span>
          {linkedIds.length === 0 ? (
            <span className="ask__linked-empty">None yet</span>
          ) : (
            linkedIds.map((id) => {
              const linked = conversations.find((c) => c.id === id);
              return (
                <span key={id} className="ask__linked-chip">
                  <button type="button" className="ask__linked-chip-title" onClick={() => handleOpenConversation(id)}>
                    {linked?.title || 'Untitled'}
                  </button>
                  <button
                    type="button"
                    className="ask__linked-chip-remove"
                    onClick={() => handleUnlinkConversation(id)}
                    aria-label="Unlink conversation"
                  >
                    ✕
                  </button>
                </span>
              );
            })
          )}
          <div className="ask__link-wrap">
            <button type="button" className="ask__linked-add" onClick={() => setShowLinkPicker((v) => !v)}>
              + Link to another chat
            </button>
            {showLinkPicker && (
              <div className="ask__history-panel">
                {conversations.filter((c) => c.id !== conversationId && !linkedIds.includes(c.id)).length === 0 ? (
                  <p className="ask__history-empty">No other chats to link.</p>
                ) : (
                  conversations
                    .filter((c) => c.id !== conversationId && !linkedIds.includes(c.id))
                    .map((c) => (
                      <div key={c.id} className="ask__history-item" onClick={() => !linking && handleLinkConversation(c.id)}>
                        <div className="ask__history-item-info">
                          <span className="ask__history-item-title">{c.title || 'Untitled'}</span>
                          <span className="ask__history-item-time">{formatRelativeTime(c.updatedAt)}</span>
                        </div>
                      </div>
                    ))
                )}
              </div>
            )}
          </div>
        </div>
      )}

      <div className="ask__log" ref={scrollRef}>
        {loadingConversation ? (
          <p className="ask__history-empty">Loading conversation…</p>
        ) : chatLog.length === 0 ? (
          <div className="ask__empty">
            <div className="ask__hero">
              <h2 className="ask__hero-title">What can I do for you?</h2>
              <p className="ask__hero-text">Ask about your contracts, get documents in Word or PDF, or let me prepare tasks and changes for you to confirm.</p>
            </div>
            <div className="ask__caps">
              {CAPABILITIES.map((c) => (
                <div key={c.key} className="ask__cap">
                  <div className="ask__cap-head">
                    <span className={`ask__cap-icon ask__cap-icon--${c.key}`}><Icon>{CAPABILITY_ICONS[c.key]}</Icon></span>
                    <div>
                      <span className="ask__cap-title">{c.title}</span>
                      <span className="ask__cap-text">{c.text}</span>
                    </div>
                  </div>
                  {c.prompts.map((p) => (
                    <button key={p} type="button" className="ask__cap-prompt" onClick={() => handleSend(p)}>
                      {p}
                    </button>
                  ))}
                </div>
              ))}
            </div>
          </div>
        ) : (
          chatLog.map((msg) => (
            <div key={msg.id} className={`ask__bubble-row ask__bubble-row--${msg.role}`}>
              <div className={`ask__bubble ask__bubble--${msg.role} ${msg.chart || (msg.artifacts || []).length ? 'ask__bubble--chart' : ''}`}>
                {msg.chart && <ChartBubble chart={msg.chart} />}
                {msg.role === 'assistant' ? (
                  <div className="ask__markdown">
                    <ReactMarkdown remarkPlugins={[remarkGfm]} components={MARKDOWN_COMPONENTS}>
                      {msg.text}
                    </ReactMarkdown>
                  </div>
                ) : (
                  msg.text
                )}
                {(msg.artifacts || []).length > 0 && (
                  <div className="ask__artifacts">
                    {msg.artifacts.map((a) =>
                      a.type === 'document' ? (
                        <DocumentCard key={a.id} doc={a} />
                      ) : a.type === 'table' ? (
                        <TableCard key={a.id} table={a} />
                      ) : (
                        <ActionCard
                          key={a.id}
                          action={a}
                          onConfirm={() => handleConfirmAction(msg.id, a)}
                          onCancel={() => updateArtifact(msg.id, a.id, { state: 'cancelled' })}
                        />
                      )
                    )}
                  </div>
                )}
                {msg.role === 'assistant' && msg.text && msg.text.length > 200 && <AnswerTools text={msg.text} />}
              </div>
            </div>
          ))
        )}
        {sending && (
          <div className="ask__bubble-row ask__bubble-row--assistant">
            <div className="ask__bubble ask__bubble--assistant ask__bubble--status">
              <span className="ask__dot" />
              <span className="ask__dot" />
              <span className="ask__dot" />
              {statusText && <span className="ask__status-text">{statusText}</span>}
            </div>
          </div>
        )}
      </div>

      <div className="ask__quick-prompts">
        {QUICK_PROMPTS.map((qp) => (
          <button
            key={qp.label}
            type="button"
            className="ask__quick-prompt"
            onClick={() => handleSend(qp.prompt)}
            disabled={sending}
          >
            {qp.label}
          </button>
        ))}
      </div>

      <div className="ask__composer">
        <textarea
          className="ask__input"
          placeholder="Ask, or tell me what to do: “write a renewal notice for Thames in Word”, “create a task for Ana by Friday”…"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={handleKeyDown}
          rows={1}
        />
        <button type="button" className="ask__send-btn" onClick={() => handleSend()} disabled={!input.trim() || sending}>
          Send
        </button>
      </div>
    </div>
  );
}

export default AskAIScreen;