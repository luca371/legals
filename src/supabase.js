import { createClient } from '@supabase/supabase-js';
import { invokeFunction } from './functionsClient';

const supabaseUrl = process.env.REACT_APP_SUPABASE_URL;
const supabaseAnonKey = process.env.REACT_APP_SUPABASE_ANON_KEY;

export const supabase = createClient(supabaseUrl, supabaseAnonKey);

export const loginWithEmail = (email, password) =>
  supabase.auth.signInWithPassword({ email, password });

export const registerWithEmail = (email, password) =>
  supabase.auth.signUp({ email, password });

export const loginWithGoogle = () =>
  supabase.auth.signInWithOAuth({ provider: 'google' });

export const loginWithMicrosoft = () =>
  supabase.auth.signInWithOAuth({ provider: 'azure' });

export const logout = () => supabase.auth.signOut();

export const sendPasswordReset = (email) =>
  supabase.auth.resetPasswordForEmail(email, {
    redirectTo: `${window.location.origin}/reset-password`,
  });

export const updatePassword = (newPassword) =>
  supabase.auth.updateUser({ password: newPassword });

// Only used if the "Reset Password" email template is ever switched (needs
// custom SMTP) to link with ?token_hash=...&type=recovery instead of the
// default hash-fragment tokens — verifyOtp exchanges that token_hash for a
// session.
export const verifyPasswordResetToken = (tokenHash, type = 'recovery') =>
  supabase.auth.verifyOtp({ token_hash: tokenHash, type });

// What two-factor step the signed-in user still needs: 'ok', 'verify' (has an
// authenticator, session not yet verified) or 'enroll' (an admin without one).
export const getMfaStep = async (isAdmin) => {
  const { data, error } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
  if (error) {
    console.error('Could not read two-factor status:', error);
    return isAdmin ? 'verify' : 'ok';
  }
  if (data.currentLevel === 'aal2') return 'ok';
  if (data.nextLevel === 'aal2') return 'verify';
  return isAdmin ? 'enroll' : 'ok';
};

export const getSession = async () => {
  const { data } = await supabase.auth.getSession();
  return data.session;
};

export const onAuthStateChange = (callback) => {
  const { data: listener } = supabase.auth.onAuthStateChange((_event, session) => {
    callback(session?.user ?? null);
  });
  return () => listener.subscription.unsubscribe();
};

export const getUserStatus = async (user) => {
  if (!user) return { isAdmin: false, profile: 'reader', isActive: true };

  const { data, error } = await supabase
    .from('users')
    .select('profile, is_admin, is_active, is_deleted')
    .eq('id', user.id)
    .single();

  if (error || !data) return { isAdmin: false, profile: 'reader', isActive: true };

  // profile is the source of truth; is_admin covers a database not yet migrated.
  const profile = ['admin', 'writer', 'reader'].includes(data.profile)
    ? data.profile
    : data.is_admin === true ? 'admin' : 'reader';

  return {
    isAdmin: profile === 'admin',
    profile,
    isActive: data.is_active !== false && data.is_deleted !== true,
  };
};

export const getCurrentTenantId = async () => {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session) return null;
  const { data } = await supabase
    .from('users')
    .select('tenant_id')
    .eq('id', session.user.id)
    .single();
  return data?.tenant_id ?? null;
};

export const listUsers = async () => {
  const { data, error } = await supabase
    .from('users')
    .select('*')
    .eq('is_deleted', false)
    .order('created_at', { ascending: false });
  if (error) throw error;
  return data.map((u) => ({
    id: u.id,
    firstName: u.first_name,
    lastName: u.last_name,
    email: u.email,
    role: u.role,
    profile: u.profile || (u.is_admin ? 'admin' : 'reader'),
    department: u.department,
    employeeId: u.employee_id,
    isActive: u.is_active,
    isDeleted: u.is_deleted,
  }));
};

export const createUserAsAdmin = async (userData) => {
  const { data, error } = await supabase.functions.invoke('admin-create-user', {
    body: userData,
  });

  if (error) {
    let message = error.message;
    if (error.context && typeof error.context.json === 'function') {
      try {
        const parsed = await error.context.json();
        if (parsed?.error) message = parsed.error;
      } catch {
        // response body wasn't JSON — keep the generic message
      }
    }
    throw new Error(message || 'Failed to create user.');
  }
  return data.userId;
};

export const updateUserProfile = (uid, updates) =>
  supabase
    .from('users')
    .update({
      first_name: updates.firstName,
      last_name: updates.lastName,
      role: updates.role,
      // Only sent when the admin actually picked one; the database trigger keeps is_admin in step.
      ...(updates.profile ? { profile: updates.profile } : {}),
      department: updates.department || '',
      employee_id: updates.employeeId || '',
      updated_at: new Date().toISOString(),
    })
    .eq('id', uid);

export const sendInviteEmail = (email) =>
  supabase.auth.resetPasswordForEmail(email, {
    redirectTo: `${window.location.origin}/reset-password`,
  });

export const setUserActive = (uid, isActive) =>
  supabase
    .from('users')
    .update({ is_active: isActive, updated_at: new Date().toISOString() })
    .eq('id', uid);

export const softDeleteUser = (uid) =>
  supabase
    .from('users')
    .update({ is_active: false, is_deleted: true, updated_at: new Date().toISOString() })
    .eq('id', uid);

export const getCurrentUser = async () => {
  const { data: { session } } = await supabase.auth.getSession();
  return session?.user ?? null;
};

// Fire-and-forget by design (like indexObject) - a failed audit write should
// never block the action it's logging. Only covers actions taken by a
// logged-in tenant user; anonymous actions on public approval/review links
// have no tenant session to attribute the entry to, so those aren't logged.
const VIEW_LOG_WINDOW_MS = 30 * 60 * 1000;

// Opening the same record over and over (or refreshing) should not flood the
// log: a view is recorded at most once per 30 minutes per record and browser.
const viewedRecently = (objectType, objectId) => {
  try {
    const key = `esovia_viewed_${objectType}_${objectId}`;
    const last = Number(localStorage.getItem(key) || 0);
    if (Date.now() - last < VIEW_LOG_WINDOW_MS) return true;
    localStorage.setItem(key, String(Date.now()));
  } catch {
    // storage blocked: fall back to logging every view
  }
  return false;
};

// Compares the row as it was with the values about to be saved and describes
// the differences, so the audit log can say what changed, not just that
// something did. `fields` maps a label to { before, after } values.
const describeChanges = (fields) => {
  const normalize = (v) => (v === undefined || v === null || v === '' ? null : v);
  const same = (a, b) => JSON.stringify(normalize(a)) === JSON.stringify(normalize(b));
  const short = (v) => {
    const text = normalize(v) === null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
    return text.length > 80 ? `${text.slice(0, 77)}...` : text;
  };
  const changes = [];
  for (const [field, { before, after, longText, keyed }] of Object.entries(fields)) {
    if (same(before, after)) continue;
    if (longText) {
      changes.push({ field, edited: true });
    } else if (keyed) {
      const b = before || {};
      const a = after || {};
      for (const key of new Set([...Object.keys(b), ...Object.keys(a)])) {
        if (!same(b[key], a[key])) changes.push({ field: `${field}: ${key}`, from: short(b[key]), to: short(a[key]) });
      }
    } else {
      changes.push({ field, from: short(before), to: short(after) });
    }
  }
  return changes;
};

export const logAuditEvent = async (action, objectType, objectId, objectLabel, details = {}) => {
  if (action === 'viewed' && objectId && viewedRecently(objectType, objectId)) return;
  try {
    const tenantId = await getCurrentTenantId();
    if (!tenantId) return;
    const user = await getCurrentUser();
    const { error } = await supabase.from('audit_log').insert({
      tenant_id: tenantId,
      actor_email: user?.email || '',
      action,
      object_type: objectType,
      object_id: objectId || null,
      object_label: objectLabel || '',
      details,
    });
    if (error) console.warn('Failed to log audit event:', error);
  } catch (err) {
    console.warn('Failed to log audit event:', err);
  }
};

export const listAuditLog = async (limit = 500) => {
  const { data, error } = await supabase
    .from('audit_log')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(limit);
  if (error) throw error;
  return data.map((r) => ({
    id: r.id,
    actorEmail: r.actor_email,
    action: r.action,
    objectType: r.object_type,
    objectId: r.object_id,
    objectLabel: r.object_label,
    details: r.details || {},
    createdAt: r.created_at,
  }));
};

// Ask AI conversation history, private per user (RLS keys off auth.uid(),
// not tenant) - each user only ever sees their own past chats, even
// teammates in the same tenant.
export const listAskAiConversations = async () => {
  const { data, error } = await supabase
    .from('ask_ai_conversations')
    .select('id, title, updated_at')
    .order('updated_at', { ascending: false });
  if (error) throw error;
  return data.map((c) => ({ id: c.id, title: c.title, updatedAt: c.updated_at }));
};

export const getAskAiConversation = async (id) => {
  const { data, error } = await supabase.from('ask_ai_conversations').select('*').eq('id', id).single();
  if (error) throw error;
  return {
    id: data.id,
    title: data.title,
    chatLog: data.chat_log || [],
    history: data.history || [],
    linkedIds: data.linked_ids || [],
  };
};

export const saveAskAiConversation = async ({ id, title, chatLog, history }) => {
  const tenantId = await getCurrentTenantId();
  const user = await getCurrentUser();
  if (id) {
    const { error } = await supabase
      .from('ask_ai_conversations')
      .update({ title, chat_log: chatLog, history, updated_at: new Date().toISOString() })
      .eq('id', id);
    if (error) throw error;
    return id;
  }
  const { data, error } = await supabase
    .from('ask_ai_conversations')
    .insert({ tenant_id: tenantId, user_id: user?.id, title, chat_log: chatLog, history })
    .select('id')
    .single();
  if (error) throw error;
  return data.id;
};

export const deleteAskAiConversation = async (id) => {
  const { error } = await supabase.from('ask_ai_conversations').delete().eq('id', id);
  if (error) throw error;
};

// Symmetric - linking A to B also links B to A, so either chat's "linked
// chats" list shows the other, no matter which side you started from.
export const linkAskAiConversations = async (idA, idB) => {
  const [convA, convB] = await Promise.all([getAskAiConversation(idA), getAskAiConversation(idB)]);
  const linksA = [...new Set([...convA.linkedIds, idB])];
  const linksB = [...new Set([...convB.linkedIds, idA])];
  const { error: errorA } = await supabase.from('ask_ai_conversations').update({ linked_ids: linksA }).eq('id', idA);
  if (errorA) throw errorA;
  const { error: errorB } = await supabase.from('ask_ai_conversations').update({ linked_ids: linksB }).eq('id', idB);
  if (errorB) throw errorB;
};

export const unlinkAskAiConversations = async (idA, idB) => {
  const [convA, convB] = await Promise.all([getAskAiConversation(idA), getAskAiConversation(idB)]);
  const linksA = convA.linkedIds.filter((id) => id !== idB);
  const linksB = convB.linkedIds.filter((id) => id !== idA);
  const { error: errorA } = await supabase.from('ask_ai_conversations').update({ linked_ids: linksA }).eq('id', idA);
  if (errorA) throw errorA;
  const { error: errorB } = await supabase.from('ask_ai_conversations').update({ linked_ids: linksB }).eq('id', idB);
  if (errorB) throw errorB;
};

export const listAccounts = async () => {
  const { data, error } = await supabase
    .from('accounts')
    .select('*')
    .order('created_at', { ascending: false });
  if (error) throw error;
  return data.map((a) => ({
    id: a.id,
    name: a.name,
    country: a.country,
    city: a.city,
    address: a.address,
    taxRegistrationNumber: a.tax_registration_number,
    abbreviation: a.abbreviation,
    registeredOffice: a.registered_office,
    status: a.status,
    customFields: a.custom_fields || {},
    createdBy: a.created_by,
    createdAt: a.created_at,
  }));
};

export const getAccount = async (id) => {
  const { data, error } = await supabase.from('accounts').select('*').eq('id', id).single();
  if (error) throw error;
  return {
    id: data.id,
    name: data.name,
    country: data.country,
    city: data.city,
    address: data.address,
    taxRegistrationNumber: data.tax_registration_number,
    abbreviation: data.abbreviation,
    registeredOffice: data.registered_office,
    status: data.status,
    customFields: data.custom_fields || {},
    lastScreening: data.last_screening || null,
    createdBy: data.created_by,
    createdAt: data.created_at,
  };
};

export const createAccount = async (account) => {
  const tenantId = await getCurrentTenantId();
  const user = await getCurrentUser();
  const { data, error } = await supabase
    .from('accounts')
    .insert({
      tenant_id: tenantId,
      name: account.name,
      country: account.country,
      city: account.city,
      address: account.address,
      tax_registration_number: account.taxRegistrationNumber,
      abbreviation: account.abbreviation || '',
      registered_office: account.registeredOffice || '',
      status: account.status || 'Active',
      custom_fields: account.customFields || {},
      created_by: user?.email || '',
    })
    .select()
    .single();
  if (error) throw error;
  logAuditEvent('created', 'account', data.id, data.name);
  return data;
};

export const deleteAccount = async (id) => {
  const existing = await supabase.from('accounts').select('name').eq('id', id).maybeSingle();
  const { error } = await supabase.from('accounts').delete().eq('id', id);
  if (error) throw error;
  logAuditEvent('deleted', 'account', id, existing.data?.name || '');
};

export const updateAccount = async (id, updates) => {
  const { data: before } = await supabase
    .from('accounts')
    .select('name, country, city, address, tax_registration_number, abbreviation, registered_office, status, custom_fields')
    .eq('id', id)
    .maybeSingle();
  const { error } = await supabase
    .from('accounts')
    .update({
      name: updates.name,
      country: updates.country,
      city: updates.city,
      address: updates.address,
      tax_registration_number: updates.taxRegistrationNumber,
      abbreviation: updates.abbreviation || '',
      registered_office: updates.registeredOffice || '',
      status: updates.status,
      custom_fields: updates.customFields || {},
      updated_at: new Date().toISOString(),
    })
    .eq('id', id);
  if (error) throw error;
  const changes = before
    ? describeChanges({
        Name: { before: before.name, after: updates.name },
        Country: { before: before.country, after: updates.country },
        City: { before: before.city, after: updates.city },
        Address: { before: before.address, after: updates.address },
        'Tax ID': { before: before.tax_registration_number, after: updates.taxRegistrationNumber },
        Abbreviation: { before: before.abbreviation, after: updates.abbreviation },
        'Registered office': { before: before.registered_office, after: updates.registeredOffice },
        Status: { before: before.status, after: updates.status },
        'Custom field': { before: before.custom_fields, after: updates.customFields, keyed: true },
      })
    : [];
  if (changes.length > 0) logAuditEvent('updated', 'account', id, updates.name || before?.name || '', { changes });
};

// Playbooks live at the organization level (e.g. "Procurement rules", "GDPR
// rules") — each one gets assigned to whichever accounts it applies to, and
// the reviewer then picks a subset of the account's assigned playbooks when
// running Review AI on a specific agreement.
const mapPlaybook = (p) => ({
  id: p.id,
  title: p.title,
  body: p.body || '',
  obligations: p.obligations || '',
  reviewCriteria: p.review_criteria || '',
  screeningCriteria: p.screening_criteria || '',
  approvalRules: p.approval_rules || '',
  // null = every agent action allowed
  permittedActions: Array.isArray(p.permitted_actions) ? p.permitted_actions : null,
  createdAt: p.created_at,
});

const playbookPayload = (playbook) => ({
  title: playbook.title,
  body: playbook.body || '',
  obligations: playbook.obligations || '',
  review_criteria: playbook.reviewCriteria || '',
  screening_criteria: playbook.screeningCriteria || '',
  approval_rules: playbook.approvalRules || '',
  permitted_actions: Array.isArray(playbook.permittedActions) ? playbook.permittedActions : null,
});

export const listPlaybooks = async () => {
  const { data, error } = await supabase.from('playbooks').select('*').order('created_at', { ascending: false });
  if (error) throw error;
  return data.map(mapPlaybook);
};

export const createPlaybook = async (playbook) => {
  const tenantId = await getCurrentTenantId();
  const { data, error } = await supabase
    .from('playbooks')
    .insert({ tenant_id: tenantId, ...playbookPayload(playbook) })
    .select()
    .single();
  if (error) throw error;
  return data;
};

export const updatePlaybook = async (id, playbook) => {
  const { error } = await supabase
    .from('playbooks')
    .update({ ...playbookPayload(playbook), updated_at: new Date().toISOString() })
    .eq('id', id);
  if (error) throw error;
};

export const deletePlaybook = async (id) => {
  const { error } = await supabase.from('playbooks').delete().eq('id', id);
  if (error) throw error;
};

export const listAssignedPlaybookIds = async (accountId) => {
  const { data, error } = await supabase.from('account_playbooks').select('playbook_id').eq('account_id', accountId);
  if (error) throw error;
  return data.map((r) => r.playbook_id);
};

export const setAccountPlaybooks = async (accountId, playbookIds) => {
  const tenantId = await getCurrentTenantId();
  const { error: deleteError } = await supabase.from('account_playbooks').delete().eq('account_id', accountId);
  if (deleteError) throw deleteError;
  if (playbookIds.length === 0) return;
  const { error: insertError } = await supabase
    .from('account_playbooks')
    .insert(playbookIds.map((playbookId) => ({ tenant_id: tenantId, account_id: accountId, playbook_id: playbookId })));
  if (insertError) throw insertError;
};

// Full playbook objects assigned to one account — what Review AI's
// playbook picker is populated from.
export const listPlaybooksByAccount = async (accountId) => {
  const { data, error } = await supabase
    .from('account_playbooks')
    .select('playbook_id, playbooks(*)')
    .eq('account_id', accountId);
  if (error) throw error;
  return data.filter((r) => r.playbooks).map((r) => mapPlaybook(r.playbooks));
};

export const listAgreementsByAccount = async (accountId) => {
  const { data, error } = await supabase
    .from('agreements')
    .select('*')
    .eq('account_id', accountId)
    .order('created_at', { ascending: false });
  if (error) throw error;
  return data.map((a) => ({
    id: a.id,
    accountId: a.account_id,
    accountName: a.account_name,
    account2Id: a.account2_id || '',
    account2Name: a.account2_name || '',
    title: a.title,
    agreementType: a.agreement_type,
    agreementSubtype: a.agreement_subtype,
    language: a.language,
    status: a.status,
    effectiveDate: a.effective_date,
    endDate: a.end_date,
    templateId: a.template_id,
    contentHtml: a.content_html,
    customFields: a.custom_fields || {},
    lastAiReview: a.last_ai_review || null,
    createdBy: a.created_by,
    createdAt: a.created_at,
  }));
};

export const listAgreements = async () => {
  const { data, error } = await supabase
    .from('agreements')
    .select('*')
    .order('created_at', { ascending: false });
  if (error) throw error;
  return data.map((a) => ({
    id: a.id,
    accountId: a.account_id,
    accountName: a.account_name,
    account2Id: a.account2_id || '',
    account2Name: a.account2_name || '',
    title: a.title,
    agreementType: a.agreement_type,
    agreementSubtype: a.agreement_subtype,
    language: a.language,
    status: a.status,
    effectiveDate: a.effective_date,
    endDate: a.end_date,
    templateId: a.template_id,
    contentHtml: a.content_html,
    customFields: a.custom_fields || {},
    attachments: a.attachments || [],
    reviewSessions: a.review_sessions || [],
    docusignEnvelopes: a.docusign_envelopes || [],
    relatedAgreementId: a.related_agreement_id || null,
    relationType: a.relation_type || null,
    reminderDaysOverride: a.reminder_days_override || null,
    noticePeriodDays: a.notice_period_days ?? null,
    noticeDeadline: a.notice_deadline || null,
    autoRenewal: a.auto_renewal ?? null,
    lastAiReview: a.last_ai_review || null,
    createdBy: a.created_by,
    createdAt: a.created_at,
    updatedAt: a.updated_at,
  }));
};

export const getAgreement = async (id) => {
  const { data, error } = await supabase.from('agreements').select('*').eq('id', id).single();
  if (error) throw error;
  return {
    id: data.id,
    accountId: data.account_id,
    accountName: data.account_name,
    account2Id: data.account2_id || '',
    account2Name: data.account2_name || '',
    title: data.title,
    agreementType: data.agreement_type,
    agreementSubtype: data.agreement_subtype,
    language: data.language,
    status: data.status,
    effectiveDate: data.effective_date,
    endDate: data.end_date,
    templateId: data.template_id,
    contentHtml: data.content_html,
    customFields: data.custom_fields || {},
    attachments: data.attachments || [],
    reviewSessions: data.review_sessions || [],
    docusignEnvelopes: data.docusign_envelopes || [],
    sfFiles: data.sf_files || {},
    sfContractId: data.sf_contract_id || null,
    relatedAgreementId: data.related_agreement_id || null,
    relationType: data.relation_type || null,
    reminderDaysOverride: data.reminder_days_override || null,
    noticePeriodDays: data.notice_period_days ?? null,
    noticeDeadline: data.notice_deadline || null,
    autoRenewal: data.auto_renewal ?? null,
    lastAiReview: data.last_ai_review || null,
    createdBy: data.created_by,
    createdAt: data.created_at,
    updatedAt: data.updated_at,
  };
};

// Agreements that point AT this one (e.g. its renewals/amendments) — the
// reverse direction of relatedAgreementId, for showing "renewed by X".
export const listAgreementsRelatedTo = async (agreementId) => {
  const { data, error } = await supabase
    .from('agreements')
    .select('id, title, relation_type')
    .eq('related_agreement_id', agreementId);
  if (error) throw error;
  return data.map((a) => ({ id: a.id, title: a.title, relationType: a.relation_type }));
};

// A compact summary of the latest Review AI run, persisted so account
// health scores can be computed without re-running AI review on every
// account list load. { riskLevel, highRiskCount, playbookViolationCount, reviewedAt }
export const saveAgreementReviewSummary = async (agreementId, summary) => {
  const { error } = await supabase
    .from('agreements')
    .update({ last_ai_review: summary, updated_at: new Date().toISOString() })
    .eq('id', agreementId);
  if (error) throw error;
};

export const createAgreement = async (agreement) => {
  const tenantId = await getCurrentTenantId();
  const user = await getCurrentUser();
  const { data, error } = await supabase
    .from('agreements')
    .insert({
      tenant_id: tenantId,
      account_id: agreement.accountId || null,
      account_name: agreement.accountName || '',
      ...(agreement.account2Id ? { account2_id: agreement.account2Id, account2_name: agreement.account2Name || '' } : {}),
      title: agreement.title,
      agreement_type: agreement.agreementType || '',
      agreement_subtype: agreement.agreementSubtype || '',
      language: agreement.language || 'English',
      status: agreement.status || 'Draft',
      effective_date: agreement.effectiveDate || null,
      end_date: agreement.endDate || null,
      template_id: agreement.templateId || null,
      content_html: agreement.contentHtml || '',
      custom_fields: agreement.customFields || {},
      created_by: user?.email || '',
    })
    .select()
    .single();
  if (error) throw error;
  logAuditEvent('created', 'agreement', data.id, data.title);
  return data;
};

export const updateAgreement = async (id, updates) => {
  const { data: before } = await supabase
    .from('agreements')
    .select('title, status, content_html, effective_date, end_date, custom_fields, related_agreement_id, relation_type, reminder_days_override, notice_period_days, auto_renewal')
    .eq('id', id)
    .maybeSingle();
  const payload = { updated_at: new Date().toISOString() };
  if (updates.title !== undefined) payload.title = updates.title;
  if (updates.accountId !== undefined) {
    payload.account_id = updates.accountId || null;
    payload.account_name = updates.accountName || '';
  }
  if (updates.account2Id !== undefined) {
    payload.account2_id = updates.account2Id || null;
    payload.account2_name = updates.account2Name || '';
  }
  if (updates.status !== undefined) payload.status = updates.status;
  if (updates.contentHtml !== undefined) payload.content_html = updates.contentHtml;
  if (updates.effectiveDate !== undefined) payload.effective_date = updates.effectiveDate;
  if (updates.endDate !== undefined) payload.end_date = updates.endDate;
  if (updates.customFields !== undefined) payload.custom_fields = updates.customFields;
  if (updates.relatedAgreementId !== undefined) payload.related_agreement_id = updates.relatedAgreementId;
  if (updates.relationType !== undefined) payload.relation_type = updates.relationType;
  if (updates.reminderDaysOverride !== undefined) payload.reminder_days_override = updates.reminderDaysOverride;
  if (updates.noticePeriodDays !== undefined) {
    payload.notice_period_days = updates.noticePeriodDays;
    // A new deadline gets its own reminders.
    payload.notice_reminders_sent = [];
  }
  if (updates.autoRenewal !== undefined) payload.auto_renewal = updates.autoRenewal;
  const { data, error } = await supabase.from('agreements').update(payload).eq('id', id).select().single();
  if (error) throw error;
  const changes = before
    ? describeChanges({
        Title: { before: before.title, after: data.title },
        Status: { before: before.status, after: data.status },
        'Start date': { before: before.effective_date, after: data.effective_date },
        'End date': { before: before.end_date, after: data.end_date },
        Content: { before: before.content_html, after: data.content_html, longText: true },
        'Custom field': { before: before.custom_fields, after: data.custom_fields, keyed: true },
        'Linked agreement': { before: before.related_agreement_id, after: data.related_agreement_id },
        'Link type': { before: before.relation_type, after: data.relation_type },
        'Reminder days': { before: before.reminder_days_override, after: data.reminder_days_override },
        'Notice period (days)': { before: before.notice_period_days, after: data.notice_period_days },
        'Auto-renewal': { before: before.auto_renewal, after: data.auto_renewal },
      })
    : [];
  const statusChange = changes.find((c) => c.field === 'Status');
  if (statusChange) {
    logAuditEvent('status_changed', 'agreement', id, data.title, {
      status: data.status,
      from: statusChange.from,
      changes: changes.filter((c) => c !== statusChange),
    });
  } else if (changes.length > 0) {
    logAuditEvent('updated', 'agreement', id, data.title, { changes });
  }
  return data;
};

export const listTemplates = async () => {
  const { data, error } = await supabase
    .from('templates')
    .select('*')
    .order('created_at', { ascending: false });
  if (error) throw error;
  return data.map((t) => ({
    id: t.id,
    name: t.title,
    agreementType: t.agreement_type,
    agreementSubtype: t.agreement_subtype,
    language: t.language,
    contentHtml: t.content_html,
    fieldsUsed: t.fields || [],
    createdBy: t.created_by,
    createdAt: t.created_at,
  }));
};

export const saveTemplate = async (template) => {
  const tenantId = await getCurrentTenantId();
  const user = await getCurrentUser();
  const { data, error } = await supabase
    .from('templates')
    .insert({
      tenant_id: tenantId,
      title: template.name,
      agreement_type: template.agreementType,
      agreement_subtype: template.agreementSubtype,
      language: template.language || 'English',
      content_html: template.contentHtml || '',
      fields: template.fieldsUsed || [],
      created_by: user?.email || '',
    })
    .select()
    .single();
  if (error) throw error;
  return data;
};

export const updateTemplate = async (id, template) => {
  const { data, error } = await supabase
    .from('templates')
    .update({
      title: template.name,
      agreement_type: template.agreementType,
      agreement_subtype: template.agreementSubtype,
      language: template.language || 'English',
      content_html: template.contentHtml || '',
      fields: template.fieldsUsed || [],
      updated_at: new Date().toISOString(),
    })
    .eq('id', id)
    .select()
    .single();
  if (error) throw error;
  return data;
};

export const deleteTemplate = async (id) => {
  const { error } = await supabase.from('templates').delete().eq('id', id);
  if (error) throw error;
};

export const createReviewRequest = async ({
  agreementId,
  agreementTitle,
  attachmentId,
  attachmentName,
  originalHtml,
  reviewerEmail,
  reviewerName,
  message,
  sequence,
  batchId,
  requestedBy,
}) => {
  const tenantId = await getCurrentTenantId();
  const { data, error } = await supabase
    .from('review_requests')
    .insert({
      tenant_id: tenantId,
      agreement_id: agreementId,
      agreement_title: agreementTitle,
      attachment_id: attachmentId,
      attachment_name: attachmentName,
      original_html: originalHtml,
      reviewer_email: reviewerEmail,
      reviewer_name: reviewerName || '',
      message: message || '',
      status: 'Pending',
      sequence: sequence || 1,
      batch_id: batchId,
      requested_by: requestedBy || '',
    })
    .select()
    .single();
  if (error) throw error;
  logAuditEvent('sent_for_review', 'agreement', agreementId, agreementTitle, { reviewerEmail });
  return data.id;
};

const mapReviewRequest = (r) => ({
  id: r.id,
  agreementId: r.agreement_id,
  agreementTitle: r.agreement_title,
  attachmentId: r.attachment_id,
  attachmentName: r.attachment_name,
  originalHtml: r.original_html,
  reviewerEmail: r.reviewer_email,
  reviewerName: r.reviewer_name,
  message: r.message,
  status: r.status,
  submittedHtml: r.submitted_html,
  redlineTokens: r.redline_tokens,
  submittedAt: r.submitted_at,
  sequence: r.sequence || 1,
  batchId: r.batch_id,
  requestedBy: r.requested_by,
  createdAt: r.created_at,
});

export const listReviewRequestsForAgreement = async (agreementId) => {
  const { data, error } = await supabase
    .from('review_requests')
    .select('*')
    .eq('agreement_id', agreementId)
    .order('created_at', { ascending: false });
  if (error) throw error;
  return data.map(mapReviewRequest);
};

// Public review page: goes through the public-link function, since the
// anonymous role cannot read review_requests.
export const getReviewRequestPublic = async (id) => {
  const { request } = await invokeFunction('public-link', { action: 'getReview', id });
  return request;
};


// Also emails the next reviewer in a sequential chain (server-side).
export const submitReviewChanges = async (id, submittedHtml, changeTokens) => {
  await invokeFunction('public-link', { action: 'submitReview', id, submittedHtml, changeTokens });
};

export const acceptReviewChanges = async (id) => {
  const { error } = await supabase
    .from('review_requests')
    .update({ status: 'Accepted', updated_at: new Date().toISOString() })
    .eq('id', id);
  if (error) throw error;
};

export const rejectReviewChanges = async (id) => {
  const { error } = await supabase
    .from('review_requests')
    .update({ status: 'Rejected', updated_at: new Date().toISOString() })
    .eq('id', id);
  if (error) throw error;
};

export const OBJECT_TYPES = ['account', 'agreement', 'template'];

const ensureObjectSchemaRow = async (objectType) => {
  const { data, error } = await supabase
    .from('object_schemas')
    .select('*')
    .eq('object_type', objectType)
    .maybeSingle();
  if (error) throw error;
  if (data) return data;

  const tenantId = await getCurrentTenantId();
  const { data: created, error: insertError } = await supabase
    .from('object_schemas')
    .insert({ tenant_id: tenantId, object_type: objectType, custom_fields: [], built_in_configs: {} })
    .select()
    .single();
  if (insertError) throw insertError;
  return created;
};

export const getObjectSchema = async (objectType) => {
  const row = await ensureObjectSchemaRow(objectType);
  return row.custom_fields || [];
};

export const addCustomField = async (objectType, field) => {
  const row = await ensureObjectSchemaRow(objectType);
  const newField = { id: `fld_${Date.now()}`, ...field };
  const customFields = [...(row.custom_fields || []), newField];
  const { error } = await supabase
    .from('object_schemas')
    .update({ custom_fields: customFields })
    .eq('id', row.id);
  if (error) throw error;
  return newField;
};

export const removeCustomField = async (objectType, fieldId) => {
  const row = await ensureObjectSchemaRow(objectType);
  const customFields = (row.custom_fields || []).filter((f) => f.id !== fieldId);
  const { error } = await supabase
    .from('object_schemas')
    .update({ custom_fields: customFields })
    .eq('id', row.id);
  if (error) throw error;
};

export const getBuiltInFieldConfigs = async (objectType) => {
  const row = await ensureObjectSchemaRow(objectType);
  return row.built_in_configs || {};
};

export const updateBuiltInFieldConfig = async (objectType, fieldKey, options) => {
  const row = await ensureObjectSchemaRow(objectType);
  const builtInConfigs = { ...(row.built_in_configs || {}), [fieldKey]: options };
  const { error } = await supabase
    .from('object_schemas')
    .update({ built_in_configs: builtInConfigs })
    .eq('id', row.id);
  if (error) throw error;
};

export const getTypeSubtypeMap = async () => {
  const row = await ensureObjectSchemaRow('agreement');
  return (row.built_in_configs || {}).agreementTypeSubtypeMap || {};
};

export const updateTypeSubtypeMap = async (map) => {
  const row = await ensureObjectSchemaRow('agreement');
  const builtInConfigs = { ...(row.built_in_configs || {}), agreementTypeSubtypeMap: map };
  const { error } = await supabase
    .from('object_schemas')
    .update({ built_in_configs: builtInConfigs })
    .eq('id', row.id);
  if (error) throw error;
};

export const generateAgreementFromTemplate = (templateHtml, formValues) => {
  let result = templateHtml || '';
  Object.entries(formValues).forEach(([key, value]) => {
    const pattern = new RegExp(`{{\\s*${key}\\s*}}`, 'gi');
    result = result.replace(pattern, value ?? '');
  });
  return result;
};

export const deleteAgreement = async (id) => {
  const existing = await supabase.from('agreements').select('title').eq('id', id).maybeSingle();
  const { error } = await supabase.from('agreements').delete().eq('id', id);
  if (error) throw error;
  logAuditEvent('deleted', 'agreement', id, existing.data?.title || '');
};

export const updateAgreementStatus = (id, status) =>
  updateAgreement(id, { status });

export const generateAgreementDocument = async (id, { templateId, status, agreementTitle }) => {
  const { error } = await supabase
    .from('agreements')
    .update({ template_id: templateId, status, updated_at: new Date().toISOString() })
    .eq('id', id);
  if (error) throw error;
  logAuditEvent('status_changed', 'agreement', id, agreementTitle || '', { status });
};

// ---- Obligations register ------------------------------------------------

const mapObligation = (o) => ({
  id: o.id,
  agreementId: o.agreement_id,
  description: o.description,
  responsibleParty: o.responsible_party || '',
  dueDate: o.due_date,
  recurrence: o.recurrence,
  trigger: o.trigger_text,
  clause: o.clause,
  sourceQuote: o.source_quote,
  status: o.status,
  source: o.source,
  createdBy: o.created_by,
  createdAt: o.created_at,
  completedAt: o.completed_at,
});

export const listObligations = async (agreementId) => {
  const { data, error } = await supabase
    .from('obligations')
    .select('*')
    .eq('agreement_id', agreementId)
    .order('due_date', { ascending: true, nullsFirst: false })
    .order('created_at', { ascending: true });
  if (error) throw error;
  return data.map(mapObligation);
};

// Obligations across every agreement (Ask E), with the agreement's title.
export const listAllObligations = async ({ status = 'open', agreementId } = {}) => {
  let query = supabase.from('obligations').select('*, agreements(title, account_name)');
  if (status !== 'all') query = query.eq('status', status);
  if (agreementId) query = query.eq('agreement_id', agreementId);
  const { data, error } = await query.order('due_date', { ascending: true, nullsFirst: false }).limit(500);
  if (error) throw error;
  return data.map((o) => ({ ...mapObligation(o), agreementTitle: o.agreements?.title || '', accountName: o.agreements?.account_name || '' }));
};

// items: [{ description, responsibleParty, dueDate, recurrence, trigger, clause, sourceQuote }]
export const createObligations = async (agreementId, items, source = 'ai') => {
  const tenantId = await getCurrentTenantId();
  const user = await getCurrentUser();
  const rows = items.map((i) => ({
    tenant_id: tenantId,
    agreement_id: agreementId,
    description: i.description,
    responsible_party: i.responsibleParty || '',
    due_date: i.dueDate || null,
    recurrence: i.recurrence || null,
    trigger_text: i.trigger || null,
    clause: i.clause || null,
    source_quote: i.sourceQuote || null,
    source,
    created_by: user?.email || '',
  }));
  const { data, error } = await supabase.from('obligations').insert(rows).select();
  if (error) throw error;
  logAuditEvent('obligations_added', 'agreement', agreementId, '', { count: rows.length, source });
  return data.map(mapObligation);
};

export const setObligationStatus = async (id, status) => {
  const { data, error } = await supabase
    .from('obligations')
    .update({ status, completed_at: status === 'done' ? new Date().toISOString() : null })
    .eq('id', id)
    .select()
    .single();
  if (error) throw error;
  return mapObligation(data);
};

export const deleteObligation = async (id) => {
  const { error } = await supabase.from('obligations').delete().eq('id', id);
  if (error) throw error;
};

// Attachments are stored as base64 inside the agreement row, so they are
// capped small. Shared by every place that adds one.
export const MAX_ATTACHMENT_BYTES = 650 * 1024;

export const addAgreementAttachment = async (agreementId, attachment) => {
  const agreement = await getAgreement(agreementId);
  const attachments = [...(agreement.attachments || []), attachment];
  const { error } = await supabase
    .from('agreements')
    .update({ attachments, updated_at: new Date().toISOString() })
    .eq('id', agreementId);
  if (error) throw error;
  logAuditEvent('document_added', 'agreement', agreementId, agreement.title, { name: attachment.name });
};

export const deleteAgreementAttachment = async (agreementId, attachmentId) => {
  const agreement = await getAgreement(agreementId);
  const removed = (agreement.attachments || []).find((a) => a.id === attachmentId);
  const attachments = (agreement.attachments || []).filter((a) => a.id !== attachmentId);
  const { error } = await supabase
    .from('agreements')
    .update({ attachments, updated_at: new Date().toISOString() })
    .eq('id', agreementId);
  if (error) throw error;
  logAuditEvent('document_removed', 'agreement', agreementId, agreement.title, { name: removed?.name || '' });
};

export const addReviewSession = async (agreementId, session) => {
  const agreement = await getAgreement(agreementId);
  const reviewSessions = [...(agreement.reviewSessions || []), session];
  const { error } = await supabase
    .from('agreements')
    .update({ review_sessions: reviewSessions, updated_at: new Date().toISOString() })
    .eq('id', agreementId);
  if (error) throw error;
};

export const updateReviewSession = async (agreementId, sessionId, patch) => {
  const agreement = await getAgreement(agreementId);
  const reviewSessions = (agreement.reviewSessions || []).map((s) =>
    s.id === sessionId ? { ...s, ...patch } : s
  );
  const { error } = await supabase
    .from('agreements')
    .update({ review_sessions: reviewSessions, updated_at: new Date().toISOString() })
    .eq('id', agreementId);
  if (error) throw error;
};

export const createApprovalRequest = async ({
  agreementId,
  agreementTitle,
  attachment,
  approverEmail,
  approverName,
  message,
  sequence,
  batchId,
  requestedBy,
}) => {
  const tenantId = await getCurrentTenantId();
  const { data, error } = await supabase
    .from('approval_requests')
    .insert({
      tenant_id: tenantId,
      agreement_id: agreementId,
      agreement_title: agreementTitle,
      attachment: attachment || null,
      approver_email: approverEmail,
      approver_name: approverName || '',
      message: message || '',
      status: 'Pending',
      sequence: sequence || 1,
      batch_id: batchId,
      requested_by: requestedBy || '',
    })
    .select()
    .single();
  if (error) throw error;
  logAuditEvent('sent_for_approval', 'agreement', agreementId, agreementTitle, { approverEmail });
  return data.id;
};

const mapApprovalRequest = (r) => ({
  id: r.id,
  agreementId: r.agreement_id,
  agreementTitle: r.agreement_title,
  attachmentName: r.attachment?.name,
  attachment: r.attachment,
  approverEmail: r.approver_email,
  approverName: r.approver_name,
  message: r.message,
  status: r.status,
  comment: r.comment,
  sequence: r.sequence || 1,
  batchId: r.batch_id,
  requestedBy: r.requested_by,
  createdAt: r.created_at ? { seconds: Math.floor(new Date(r.created_at).getTime() / 1000) } : null,
});

export const listApprovalRequestsForAgreement = async (agreementId) => {
  const { data, error } = await supabase
    .from('approval_requests')
    .select('*')
    .eq('agreement_id', agreementId)
    .order('created_at', { ascending: false });
  if (error) throw error;
  return data.map(mapApprovalRequest);
};

// Public approval page: goes through the public-link function, since the
// anonymous role cannot read approval_requests.
export const getApprovalRequest = async (id) => {
  try {
    const { request } = await invokeFunction('public-link', { action: 'getApproval', id });
    return request;
  } catch (err) {
    if (/not found/i.test(err.message)) return null;
    throw err;
  }
};


// Records the decision on the server, which also emails the next approver in
// a sequential chain, or marks the agreement Approved after the last one.
export const decideApprovalRequest = async (id, decision, comment) => {
  await invokeFunction('public-link', { action: 'decideApproval', id, decision, comment });
};

export const listAllApprovalRequests = async () => {
  const { data, error } = await supabase
    .from('approval_requests')
    .select('*')
    .order('created_at', { ascending: false });
  if (error) throw error;
  return data.map((r) => ({
    id: r.id,
    agreementId: r.agreement_id,
    agreementTitle: r.agreement_title,
    attachmentName: r.attachment?.name,
    approverEmail: r.approver_email,
    approverName: r.approver_name,
    message: r.message,
    status: r.status,
    comment: r.comment,
    requestedBy: r.requested_by,
    createdAt: r.created_at ? { seconds: Math.floor(new Date(r.created_at).getTime() / 1000) } : null,
  }));
};

export const listAllReviewRequests = async () => {
  const { data, error } = await supabase
    .from('review_requests')
    .select('*')
    .order('created_at', { ascending: false });
  if (error) throw error;
  return data.map(mapReviewRequest);
};

export const addDocusignEnvelope = async (agreementId, envelope) => {
  const agreement = await getAgreement(agreementId);
  const currentEnvelopes = agreement.docusignEnvelopes || [];
  const docusignEnvelopes = [...currentEnvelopes, envelope];
  const { error } = await supabase
    .from('agreements')
    .update({ docusign_envelopes: docusignEnvelopes, updated_at: new Date().toISOString() })
    .eq('id', agreementId);
  if (error) throw error;
  logAuditEvent(
    envelope.manual ? 'marked_signed_manually' : 'sent_for_signature',
    'agreement',
    agreementId,
    agreement.title,
    { signers: (envelope.signers || []).map((s) => s.email) }
  );
};

export const updateDocusignEnvelope = async (agreementId, envelopeId, patch) => {
  const agreement = await getAgreement(agreementId);
  const currentEnvelopes = agreement.docusignEnvelopes || [];
  const docusignEnvelopes = currentEnvelopes.map((e) =>
    e.envelopeId === envelopeId ? { ...e, ...patch } : e
  );
  const { error } = await supabase
    .from('agreements')
    .update({ docusign_envelopes: docusignEnvelopes, updated_at: new Date().toISOString() })
    .eq('id', agreementId);
  if (error) throw error;
  if (patch.status === 'completed') {
    logAuditEvent('signed', 'agreement', agreementId, agreement.title);
  }
};

export const DEFAULT_REMINDER_DAYS = [30, 14, 7, 1];

// How many days before an agreement's end date the expiry-reminders cron
// job emails its creator — one row per tenant, defaults applied client-side
// when the tenant hasn't customized it yet.
export const getReminderSettings = async () => {
  const tenantId = await getCurrentTenantId();
  const { data, error } = await supabase
    .from('tenant_settings')
    .select('reminder_days')
    .eq('tenant_id', tenantId)
    .maybeSingle();
  if (error) throw error;
  return Array.isArray(data?.reminder_days) && data.reminder_days.length > 0 ? data.reminder_days : DEFAULT_REMINDER_DAYS;
};

export const updateReminderSettings = async (reminderDays) => {
  const tenantId = await getCurrentTenantId();
  const { error } = await supabase
    .from('tenant_settings')
    .upsert({ tenant_id: tenantId, reminder_days: reminderDays, updated_at: new Date().toISOString() });
  if (error) throw error;
};

export const SIGNATURES_INCLUDED_PER_USER = 10;
export const SIGNATURE_OVERAGE_PRICE = 2;

export const getSignatureUsageThisMonth = async () => {
  const [agreements, users] = await Promise.all([listAgreements(), listUsers()]);

  const now = new Date();
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);

  let used = 0;
  agreements.forEach((a) => {
    (a.docusignEnvelopes || []).forEach((env) => {
      const sentAt = env.sentAt ? new Date(env.sentAt) : null;
      if (sentAt && sentAt >= monthStart) used += 1;
    });
  });

  const activeUsers = users.filter((u) => u.isActive).length;
  const included = activeUsers * SIGNATURES_INCLUDED_PER_USER;
  const over = Math.max(0, used - included);

  return {
    used,
    included,
    activeUsers,
    over,
    overageCost: over * SIGNATURE_OVERAGE_PRICE,
  };
};

export const listClauseLibrary = async () => {
  const { data, error } = await supabase
    .from('clause_library')
    .select('*')
    .order('created_at', { ascending: false });
  if (error) throw error;
  return data.map((c) => ({
    id: c.id,
    title: c.title,
    category: c.category || '',
    body: c.body,
    language: c.language || 'English',
    createdBy: c.created_by,
    createdAt: c.created_at,
  }));
};

export const createClause = async (clause) => {
  const tenantId = await getCurrentTenantId();
  const user = await getCurrentUser();
  const { data, error } = await supabase
    .from('clause_library')
    .insert({
      tenant_id: tenantId,
      title: clause.title,
      category: clause.category || '',
      body: clause.body,
      language: clause.language || 'English',
      created_by: user?.email || '',
    })
    .select()
    .single();
  if (error) throw error;
  return data;
};

export const deleteClause = async (id) => {
  const { error } = await supabase.from('clause_library').delete().eq('id', id);
  if (error) throw error;
};

// ---- AI features and credits ------------------------------------------------

// { featureKey: false } for switched-off features; a missing key means on.
export const getAiFeatures = async () => {
  const tenantId = await getCurrentTenantId();
  const { data, error } = await supabase.from('tenant_settings').select('ai_features').eq('tenant_id', tenantId).maybeSingle();
  if (error) throw error;
  return data?.ai_features || {};
};

export const updateAiFeatures = async (features) => {
  const tenantId = await getCurrentTenantId();
  const { error } = await supabase
    .from('tenant_settings')
    .upsert({ tenant_id: tenantId, ai_features: features, updated_at: new Date().toISOString() });
  if (error) throw error;
  logAuditEvent('updated', 'settings', tenantId, 'AI features', { features });
};

// Admins only (the database returns nothing for anyone else).
export const getCreditStatus = async () => {
  const { data, error } = await supabase.rpc('my_credit_status');
  if (error) throw error;
  const row = Array.isArray(data) ? data[0] : data;
  return { balance: row?.balance ?? 0, enforced: !!row?.enforced };
};

export const getAiUsage = async (days = 30) => {
  const { data, error } = await supabase.rpc('my_ai_usage', { p_days: days });
  if (error) throw error;
  return (data || []).map((r) => ({ feature: r.feature, calls: Number(r.calls), credits: Number(r.credits) }));
};

// ---- Tasks ------------------------------------------------------------------

const mapTask = (t) => ({
  id: t.id,
  title: t.title,
  details: t.details || '',
  taskType: t.task_type,
  status: t.status,
  dueDate: t.due_date,
  assigneeEmail: t.assignee_email || '',
  agreementId: t.agreement_id,
  agreementTitle: t.agreements?.title || '',
  accountId: t.account_id,
  obligationId: t.obligation_id,
  source: t.source,
  createdBy: t.created_by,
  createdAt: t.created_at,
  completedAt: t.completed_at,
  priority: t.priority || 'normal',
  startedAt: t.started_at || null,
  checklist: Array.isArray(t.checklist) ? t.checklist : [],
  recurrence: t.recurrence || '',
  autoKind: t.auto_kind || null,
  commentCount: t.task_comments?.[0]?.count ?? 0,
  agreement: t.agreements
    ? {
        status: t.agreements.status,
        endDate: t.agreements.end_date,
        noticeDeadline: t.agreements.notice_deadline,
        autoRenewal: !!t.agreements.auto_renewal,
        accountName: t.agreements.account_name || '',
      }
    : null,
});

const TASK_SELECT = '*, agreements(title, status, end_date, notice_deadline, auto_renewal, account_name), task_comments(count)';

export const listTasks = async ({ status = 'open', agreementId } = {}) => {
  let query = supabase.from('tasks').select(TASK_SELECT);
  if (status !== 'all') query = query.eq('status', status);
  if (agreementId) query = query.eq('agreement_id', agreementId);
  const { data, error } = await query
    .order('due_date', { ascending: true, nullsFirst: false })
    .order('created_at', { ascending: false })
    .limit(500);
  if (error) throw error;
  return data.map(mapTask);
};

// items: [{ title, details, taskType, dueDate, assigneeEmail, agreementId, accountId, obligationId }]
export const createTasks = async (items, source = 'manual') => {
  if (!items.length) return [];
  const tenantId = await getCurrentTenantId();
  const user = await getCurrentUser();
  const { data, error } = await supabase
    .from('tasks')
    .insert(
      items.map((t) => ({
        tenant_id: tenantId,
        title: t.title,
        details: t.details || '',
        task_type: t.taskType || 'other',
        due_date: t.dueDate || null,
        assignee_email: (t.assigneeEmail || '').trim() || null,
        agreement_id: t.agreementId || null,
        account_id: t.accountId || null,
        obligation_id: t.obligationId || null,
        source,
        created_by: user?.email || '',
        priority: t.priority || 'normal',
        checklist: Array.isArray(t.checklist) ? t.checklist : [],
        recurrence: t.recurrence || '',
      }))
    )
    .select(TASK_SELECT);
  if (error) throw error;
  data.forEach((t) => logAuditEvent('created', 'task', t.id, t.title, { source }));
  return data.map(mapTask);
};

export const updateTask = async (id, updates) => {
  const payload = {};
  if (updates.title !== undefined) payload.title = updates.title;
  if (updates.details !== undefined) payload.details = updates.details;
  if (updates.taskType !== undefined) payload.task_type = updates.taskType;
  if (updates.dueDate !== undefined) {
    payload.due_date = updates.dueDate || null;
    payload.reminder_sent_at = null;
  }
  if (updates.assigneeEmail !== undefined) payload.assignee_email = (updates.assigneeEmail || '').trim() || null;
  if (updates.agreementId !== undefined) payload.agreement_id = updates.agreementId || null;
  if (updates.accountId !== undefined) payload.account_id = updates.accountId || null;
  if (updates.status !== undefined) {
    payload.status = updates.status;
    payload.completed_at = updates.status === 'done' ? new Date().toISOString() : null;
  }
  if (updates.priority !== undefined) payload.priority = updates.priority || 'normal';
  if (updates.checklist !== undefined) payload.checklist = updates.checklist || [];
  if (updates.recurrence !== undefined) payload.recurrence = updates.recurrence || '';
  if (updates.startedAt !== undefined) payload.started_at = updates.startedAt || null;
  const { error } = await supabase.from('tasks').update(payload).eq('id', id);
  if (error) throw error;
};

// Same change on several tasks at once (bulk actions).
export const updateTasks = async (ids, updates) => {
  await Promise.all(ids.map((id) => updateTask(id, updates)));
};

// Open tasks of the signed-in user: what is due today and what is overdue
// (the counter next to Tasks in the menu).
export const countMyDueTasks = async () => {
  const user = await getCurrentUser();
  const me = (user?.email || '').toLowerCase();
  if (!me) return { today: 0, overdue: 0 };
  const today = new Date().toISOString().slice(0, 10);
  const { data, error } = await supabase
    .from('tasks')
    .select('due_date, assignee_email, created_by')
    .eq('status', 'open')
    .lte('due_date', today)
    .limit(500);
  if (error) throw error;
  const mine = (data || []).filter(
    (t) => (t.assignee_email || '').toLowerCase() === me || (!t.assignee_email && (t.created_by || '').toLowerCase() === me)
  );
  return {
    today: mine.filter((t) => t.due_date === today).length,
    overdue: mine.filter((t) => t.due_date < today).length,
  };
};

export const listTaskComments = async (taskId) => {
  const { data, error } = await supabase
    .from('task_comments')
    .select('id, author_email, body, created_at')
    .eq('task_id', taskId)
    .order('created_at', { ascending: true });
  if (error) throw error;
  return data.map((c) => ({ id: c.id, authorEmail: c.author_email, body: c.body, createdAt: c.created_at }));
};

export const addTaskComment = async (taskId, body) => {
  const tenantId = await getCurrentTenantId();
  const user = await getCurrentUser();
  const { data, error } = await supabase
    .from('task_comments')
    .insert({ tenant_id: tenantId, task_id: taskId, author_email: (user?.email || '').toLowerCase(), body: body.trim() })
    .select('id, author_email, body, created_at')
    .single();
  if (error) throw error;
  return { id: data.id, authorEmail: data.author_email, body: data.body, createdAt: data.created_at };
};

export const deleteTaskComment = async (id) => {
  const { error } = await supabase.from('task_comments').delete().eq('id', id);
  if (error) throw error;
};

export const deleteTask = async (id) => {
  const { error } = await supabase.from('tasks').delete().eq('id', id);
  if (error) throw error;
};


// ---- Notifications ------------------------------------------------------------

const mapNotification = (n) => ({
  id: n.id,
  kind: n.kind,
  title: n.title,
  body: n.body,
  link: n.link,
  createdAt: n.created_at,
  readAt: n.read_at,
});

// The signed-in user's own notifications (RLS keeps it to their email).
export const listNotifications = async (limit = 30) => {
  const { data, error } = await supabase
    .from('notifications')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(limit);
  if (error) throw error;
  return data.map(mapNotification);
};

export const countUnreadNotifications = async () => {
  const { count, error } = await supabase
    .from('notifications')
    .select('id', { count: 'exact', head: true })
    .is('read_at', null);
  if (error) throw error;
  return count || 0;
};

export const markNotificationsRead = async (ids) => {
  let query = supabase.from('notifications').update({ read_at: new Date().toISOString() }).is('read_at', null);
  if (ids) query = query.in('id', ids);
  const { error } = await query;
  if (error) throw error;
};

// ---- Automation rules -----------------------------------------------------------

const mapRule = (r) => ({
  id: r.id,
  name: r.name || '',
  triggerStatus: r.trigger_status,
  taskTitle: r.task_title,
  taskType: r.task_type,
  dueInDays: r.due_in_days,
  assignee: r.assignee,
  enabled: r.enabled,
});

export const listAutomationRules = async () => {
  const { data, error } = await supabase.from('automation_rules').select('*').order('created_at', { ascending: true });
  if (error) throw error;
  return data.map(mapRule);
};

export const saveAutomationRule = async (rule) => {
  const payload = {
    name: rule.name || '',
    trigger_status: rule.triggerStatus,
    task_title: rule.taskTitle,
    task_type: rule.taskType || 'other',
    due_in_days: rule.dueInDays === '' || rule.dueInDays === null || rule.dueInDays === undefined ? null : Number(rule.dueInDays),
    assignee: (rule.assignee || 'creator').trim() || 'creator',
    enabled: rule.enabled !== false,
  };
  if (rule.id) {
    const { error } = await supabase.from('automation_rules').update(payload).eq('id', rule.id);
    if (error) throw error;
    return;
  }
  const tenantId = await getCurrentTenantId();
  const { error } = await supabase.from('automation_rules').insert({ tenant_id: tenantId, ...payload });
  if (error) throw error;
};

export const deleteAutomationRule = async (id) => {
  const { error } = await supabase.from('automation_rules').delete().eq('id', id);
  if (error) throw error;
};

// ---- Weekly monitoring ------------------------------------------------------------

export const getMonitoringSettings = async () => {
  const tenantId = await getCurrentTenantId();
  const { data, error } = await supabase
    .from('tenant_settings')
    .select('weekly_monitoring, monitoring_recipients')
    .eq('tenant_id', tenantId)
    .maybeSingle();
  if (error) throw error;
  return { enabled: !!data?.weekly_monitoring, recipients: data?.monitoring_recipients || '' };
};

export const saveMonitoringSettings = async ({ enabled, recipients }) => {
  const tenantId = await getCurrentTenantId();
  const { error } = await supabase.from('tenant_settings').upsert({
    tenant_id: tenantId,
    weekly_monitoring: !!enabled,
    monitoring_recipients: recipients || '',
    updated_at: new Date().toISOString(),
  });
  if (error) throw error;
  logAuditEvent('updated', 'settings', tenantId, 'Weekly monitoring', { enabled: !!enabled });
};

// ---- Calendar feed ------------------------------------------------------------------

export const getCalendarFeedUrl = async (regenerate = false) => {
  const { data, error } = await supabase.rpc('my_calendar_token', { p_regenerate: regenerate });
  if (error) throw error;
  if (!data) return '';
  return `${supabaseUrl}/functions/v1/calendar-feed?token=${data}`;
};

// ---- Agent activity ------------------------------------------------------------------

// Admins see the whole organization's runs; others their own (RLS).
// The AI audit trail: questions, answers and tool steps, newest first.
export const listAiInteractions = async ({ sinceDays = 30, limit = 3000 } = {}) => {
  const since = new Date(Date.now() - sinceDays * 86400000).toISOString();
  const { data, error } = await supabase
    .from('ai_interactions')
    .select('id, actor_email, fn, session_id, role, content, subject_type, subject_id, input_tokens, output_tokens, created_at')
    .gte('created_at', since)
    .order('created_at', { ascending: false })
    .limit(limit);
  if (error) throw error;
  return data.map((r) => ({
    id: r.id,
    actorEmail: r.actor_email,
    fn: r.fn,
    sessionId: r.session_id,
    role: r.role,
    content: r.content,
    subjectType: r.subject_type,
    subjectId: r.subject_id,
    inputTokens: r.input_tokens || 0,
    outputTokens: r.output_tokens || 0,
    createdAt: r.created_at,
  }));
};

export const listAgentRuns = async (limit = 200) => {
  const { data, error } = await supabase
    .from('agent_runs')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(limit);
  if (error) throw error;
  return data.map((r) => ({
    id: r.id,
    agent: r.agent,
    subjectType: r.subject_type,
    subjectId: r.subject_id,
    actorEmail: r.actor_email,
    status: r.status,
    steps: r.steps,
    inputTokens: r.input_tokens || 0,
    outputTokens: r.output_tokens || 0,
    error: r.error,
    createdAt: r.created_at,
    finishedAt: r.finished_at,
  }));
};
