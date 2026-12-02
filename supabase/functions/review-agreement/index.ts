import { corsHeaders, jsonResponse, serveWithCors } from '../_shared/cors.ts';
import { logAi } from '../_shared/ai-log.ts';
import { ANTHROPIC_MODEL, callAnthropic } from '../_shared/anthropic.ts';
import { requireWriter } from '../_shared/auth.ts';
import { enforceAiLimit } from '../_shared/ratelimit.ts';
import { accountPlaybooks, actionAllowed, actionNotAllowedResponse } from '../_shared/playbooks.ts';

const SYSTEM_PROMPT = `You are the senior contract-quality reviewer embedded in "EsoVia", a contract lifecycle management tool — the kind of review an experienced contract manager (not a lawyer) gives before a contract goes out: thorough, specific, and genuinely useful, not a generic checklist. You are given an agreement's metadata and the text of its attached document(s).

You are NOT providing legal advice, and you should not present your output as such — keep everything at the level of "an experienced contract manager would flag this," not a definitive legal conclusion. If the document text is missing, empty, or clearly not a real contract, say so plainly in "summary", give a low overallScore, and return empty arrays rather than inventing an assessment.

LANGUAGE RULE: "title", "detail", "summary", "note", "issue", and "explanation" are commentary FOR THE REVIEWER, not document content — always write those in English regardless of the document's language. "suggestedText" and "proposedText" (see TASK below) are the opposite: they become real contract text if the user inserts/applies them, so they must always be written in the SAME language the DOCUMENT TEXT below is actually written in — determine this ONLY by reading the words of the document text itself, never by inferring it from the governing-law clause, the parties' country/address, account name, or any other metadata (e.g. a contract whose governing law is Romania can still be written entirely in English — in that case "suggestedText"/"proposedText" must be English too).

Do a genuinely deep read — go clause by clause, not just a skim. Base everything only on the actual text provided — never invent clauses, terms, or facts that aren't there.

Assess FOUR categories, each scored 1-10:
- "Completeness" — does it cover the clauses you'd normally expect for this type/subtype of agreement?
- "Clarity" — is the language precise and unambiguous, or vague/contradictory in places?
- "Balance" — are obligations, risk, and remedies reasonably balanced between the parties, or is it one-sided?
- "Enforceability" — anything that reads as vague, missing a defined term, or likely unenforceable as written?

Then list:
- strengths: what's genuinely well done.
- risks: specific issues, each with a severity. Point to the actual clause/section when you can. When a risk comes from a WEAK OR RISKY CLAUSE THAT ALREADY EXISTS in the document (not something missing), ALSO give a real redline for it: "originalExcerpt" must be copied VERBATIM from the document text (exact characters, so it can be found and replaced programmatically — do not paraphrase or summarize it) covering just the problematic sentence(s), and "proposedText" is your rewritten replacement for that exact excerpt, written in the document's own language, fixing the issue while keeping the rest of the clause's intent. If the risk isn't tied to one rewritable excerpt (e.g. something structural or missing entirely), leave both null.
- suggestions: specific, actionable fixes — not generic advice like "consult a lawyer". For each one, ALSO draft ready-to-insert clause text ("suggestedText") that would address it — 1-3 sentences, written in the document's own language, using generic bracketed placeholders like [State/Country] only where a real value can't be known. If a suggestion is about deleting or rewording existing text rather than inserting new clause text, set "suggestedText" to null (use a "risks" entry with originalExcerpt/proposedText for that instead).

PLAYBOOK_PLACEHOLDER

Think it through first, then give your final answer as a JSON object wrapped exactly like this, on its own at the end: <answer>{...}</answer>

The JSON object must have exactly these fields:
{
  "overallScore": <integer 1-10>,
  "riskLevel": "low"|"medium"|"high",
  "summary": "<3-4 sentence executive summary — the kind you'd put at the top of a review memo>",
  "categories": [{"name": "Completeness"|"Clarity"|"Balance"|"Enforceability", "score": <1-10>, "note": "<one sentence, specific to this document>"}],
  "strengths": ["<specific, short point>", ...],
  "risks": [{"issue": "<short label>", "severity": "low"|"medium"|"high", "explanation": "<1-2 sentences, specific — cite the clause/section if possible>", "originalExcerpt": "<verbatim text to replace, or null>", "proposedText": "<rewritten replacement in the document's language, or null>"}],
  "suggestions": [{"title": "<short label>", "detail": "<1-2 sentences, concrete and actionable>", "suggestedText": "<ready-to-insert clause text in the document's language, or null>"}],
  "playbookViolations": [{"rule": "<the playbook rule this violates, verbatim or close to it>", "issue": "<short label>", "severity": "low"|"medium"|"high", "explanation": "<1-2 sentences>", "originalExcerpt": "<verbatim text to replace, or null>", "proposedText": "<rewritten replacement in the document's language, or null>"}]
}

"categories" must have exactly 4 entries, one per category above, in that order. Keep "strengths" to at most 5 items. Keep "risks", "suggestions", and "playbookViolations" to at most 6 items each, ordered by importance (most important first). "playbookViolations" must be an empty array if no playbook was given or the document doesn't violate any of its rules. Keep every "originalExcerpt" as short as possible — the minimum span of text that actually needs to change, never a whole paragraph — so the full response comfortably fits well within the token budget.`;

serveWithCors(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  // Signed-in, active users only: these call paid AI APIs.
  const auth = await requireWriter(req);
  if ('error' in auth) return jsonResponse({ error: auth.error }, auth.status);

  try {
    const { documentText, metadata } = await req.json();
    if (!documentText || !String(documentText).trim()) {
      return jsonResponse({ error: 'documentText is required.' }, 400);
    }

    if (metadata?.accountId) {
      const assigned = await accountPlaybooks(auth.callerClient, String(metadata.accountId));
      if (!actionAllowed(assigned, 'review')) return actionNotAllowedResponse('review');
    }
    const limited = await enforceAiLimit(auth, 'review-agreement');
    if (limited) return limited;

    const playbook = (metadata && metadata.playbook ? String(metadata.playbook) : '').trim();
    const playbookSection = playbook
      ? `This client has a custom playbook — a list of compliance rules that MUST also be checked against the document, in addition to the general review above. Check every rule and report any violation in "playbookViolations", following the same originalExcerpt/proposedText redline approach as "risks" wherever the violation ties to specific text. Playbook rules for this client:\n"""\n${playbook}\n"""`
      : 'This client has no custom playbook on file — return an empty "playbookViolations" array.';
    const systemPrompt = SYSTEM_PROMPT.replace('PLAYBOOK_PLACEHOLDER', playbookSection);

    const userMessage = `Agreement metadata (JSON):\n${JSON.stringify(metadata || {})}\n\nDocument text:\n"""\n${documentText}\n"""`;

    const data = await callAnthropic(Deno.env.get('ANTHROPIC_API_KEY') ?? '', {
      model: ANTHROPIC_MODEL,
      max_tokens: 16000,
      system: systemPrompt,
      messages: [{ role: 'user', content: userMessage }],
    });

    if (data.stop_reason === 'max_tokens') {
      console.error('Review AI: response was truncated at max_tokens. Raw text was:\n', (data.content || []).find((c: { type: string }) => c.type === 'text')?.text);
      throw new Error('The AI review was too long and got cut off — try reviewing a shorter document, or fewer playbooks at once.');
    }

    const textBlock = (data.content || []).find((c: { type: string }) => c.type === 'text');
    if (!textBlock) throw new Error('No text response from Claude.');

    const review = parseReview(textBlock.text);
    const title = metadata?.title ? `"${metadata.title}"` : 'an agreement';
    // deno-lint-ignore no-explicit-any
    const r: any = review;
    await logAi(auth, 'review-agreement', [
      { role: 'user', content: `Review ${title} with AI${playbook ? ' (with playbook rules)' : ''}.`, subjectType: 'agreement', subjectId: metadata?.agreementId ?? null },
      {
        role: 'assistant',
        content: [
          r?.summary || r?.overallSummary || '',
          Array.isArray(r?.risks) ? `${r.risks.length} risk(s)` : '',
          Array.isArray(r?.playbookViolations) ? `${r.playbookViolations.length} playbook violation(s)` : '',
        ].filter(Boolean).join('\n'),
        subjectType: 'agreement',
        subjectId: metadata?.agreementId ?? null,
        inputTokens: data.usage?.input_tokens ?? 0,
        outputTokens: data.usage?.output_tokens ?? 0,
      },
    ]);
    return jsonResponse(review);
  } catch (err) {
    console.error('Review AI error:', err);
    return jsonResponse({ error: 'Review failed.' }, 500);
  }
});

function parseReview(rawText: string) {
  const answerMatch = rawText.match(/<answer>([\s\S]*?)<\/answer>/);
  const jsonText = answerMatch ? answerMatch[1] : rawText;
  const cleaned = jsonText.replace(/```json|```/g, '').trim();

  // deno-lint-ignore no-explicit-any
  let review: any;
  try {
    review = JSON.parse(cleaned);
  } catch {
    const match = cleaned.match(/\{[\s\S]*\}/);
    if (match) {
      try {
        review = JSON.parse(match[0]);
      } catch {
        // fall through
      }
    }
  }
  if (!review || typeof review !== 'object') {
    console.error('Review AI: could not parse Claude response. Raw text was:\n', rawText);
    throw new Error('Could not parse the AI response as JSON.');
  }

  return {
    overallScore: Number(review.overallScore) || 0,
    riskLevel: review.riskLevel || 'medium',
    summary: review.summary || '',
    categories: Array.isArray(review.categories) ? review.categories : [],
    strengths: Array.isArray(review.strengths) ? review.strengths : [],
    risks: Array.isArray(review.risks) ? review.risks : [],
    suggestions: Array.isArray(review.suggestions) ? review.suggestions : [],
    playbookViolations: Array.isArray(review.playbookViolations) ? review.playbookViolations : [],
  };
}
