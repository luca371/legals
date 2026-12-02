// What a task puts at stake, and how urgent it is, from the task itself and the
// agreement it belongs to. Shared by Tasks and the agreement's Tasks tab.

export const todayIso = () => new Date().toISOString().slice(0, 10);

export const addDays = (iso, n) => {
  const d = new Date(`${iso || todayIso()}T00:00:00`);
  d.setDate(d.getDate() + n);
  return d.toISOString().slice(0, 10);
};

export const daysBetween = (fromIso, toIso) =>
  Math.round((new Date(`${toIso}T00:00:00`) - new Date(`${fromIso}T00:00:00`)) / 86400000);

export const PRIORITIES = [
  { key: 'high', label: 'High' },
  { key: 'normal', label: 'Normal' },
  { key: 'low', label: 'Low' },
];

export const RECURRENCES = [
  { key: '', label: 'Does not repeat' },
  { key: 'weekly', label: 'Every week' },
  { key: 'monthly', label: 'Every month' },
  { key: 'quarterly', label: 'Every quarter' },
  { key: 'yearly', label: 'Every year' },
];

const PRIORITY_RANK = { high: 0, normal: 1, low: 2 };

export const byPriorityThenDue = (a, b) =>
  (PRIORITY_RANK[a.priority] ?? 1) - (PRIORITY_RANK[b.priority] ?? 1) ||
  String(a.dueDate || '9999').localeCompare(String(b.dueDate || '9999'));

const NEXT_STEP = { review: 'approval', approval: 'signature', signature: 'activation' };

// One sentence on what is lost if the task slips, or null.
export function taskStake(task, today = todayIso()) {
  const a = task.agreement;
  const name = a?.accountName ? `the agreement with ${a.accountName}` : 'the agreement';
  if (a && a.autoRenewal && a.noticeDeadline && a.noticeDeadline >= today && (task.taskType === 'renewal' || task.taskType === 'other')) {
    const left = daysBetween(today, a.noticeDeadline);
    return {
      level: left <= 14 ? 'high' : 'medium',
      text: `If notice is not given by ${a.noticeDeadline} (${left === 0 ? 'today' : `${left} day${left === 1 ? '' : 's'}`}), ${name} renews automatically.`,
    };
  }
  if (a && task.taskType === 'renewal' && a.endDate && a.endDate >= today) {
    const left = daysBetween(today, a.endDate);
    return { level: left <= 30 ? 'high' : 'medium', text: `${name[0].toUpperCase()}${name.slice(1)} ends on ${a.endDate} (${left} days).` };
  }
  if (a && NEXT_STEP[task.taskType]) {
    return { level: 'medium', text: `Holds up ${name}: it cannot move on to ${NEXT_STEP[task.taskType]} until this is done.` };
  }
  if (task.taskType === 'obligation') {
    return { level: 'medium', text: `A contractual obligation: missing it can put ${a ? name : 'the agreement'} in breach.` };
  }
  return null;
}

// Higher = deserves attention sooner. Used for the order of "Focus today".
export function taskScore(task, today = todayIso()) {
  if (task.status !== 'open') return -1;
  let score = 0;
  if (task.dueDate) {
    const d = daysBetween(today, task.dueDate);
    if (d < 0) score += 20 + Math.min(-d, 30);
    else if (d === 0) score += 16;
    else if (d <= 3) score += 10 - d;
    else if (d <= 7) score += 3;
  }
  if (task.priority === 'high') score += 12;
  if (task.priority === 'low') score -= 6;
  const stake = taskStake(task, today);
  if (stake?.level === 'high') score += 14;
  else if (stake) score += 4;
  return score;
}
