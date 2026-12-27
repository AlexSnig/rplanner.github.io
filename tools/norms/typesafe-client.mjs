// A small client of TypeSafe System One (Jev): https://docs.typesafe.ai/go/api.md. The key stays in this process.
// A failed call is always an error and never an answer.

const MODEL = 'jev-1.16.0'; // supported at least until 2028-12-16; check the thresholds again before changing it
const DOLLARS_PER_MTOK = 0.042; // of the input, half of it until 2027-01-01; the output is free
const RETRY = new Set([408, 429, 500, 502, 503, 504]);

const isAnswer = ({ type, criteria }, answer) => answer?.type === type
  && (type === 'choice' ? typeof answer.choice === 'string' && Object.hasOwn(criteria, answer.choice) : typeof answer.noul === 'number' && answer.noul >= 0 && answer.noul <= 1);

export function typesafeClient({
  apiKey = process.env.TYPESAFE_API_KEY, baseUrl = process.env.TYPESAFE_BASE_URL || 'https://api.typesafe.ai',
  retries = 3, timeout = 30_000, pause = 400,
} = {}) {
  async function attempt(body) {
    let response, text;
    try {
      response = await fetch(new URL('/v1/systemone', baseUrl), {
        method: 'POST', body, signal: AbortSignal.timeout(timeout),
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      });
      text = await response.text();
    } catch (error) {
      return { error: new Error(`TypeSafe does not answer: ${error.message}`), canRetry: true };
    }
    let reply = null;
    try { reply = JSON.parse(text); } catch { /* the status says enough */ }
    if (response.ok && reply?.answers) return { reply };
    const detail = reply?.detail ?? text.slice(0, 300);
    return {
      error: new Error(`TypeSafe answered ${response.status}: ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`),
      canRetry: RETRY.has(response.status), wait: Number(response.headers.get('retry-after')) * 1000,
    };
  }

  // One request: {state, questions} → {model, answers, tokens, dollars}.
  return async function ask({ state, questions }) {
    if (!apiKey) throw new Error('TYPESAFE_API_KEY is not set.');
    const body = JSON.stringify({ model: MODEL, state, questions });
    for (let tries = 0; ; tries++) {
      const { reply, error, canRetry, wait } = await attempt(body);
      if (reply) {
        const missing = Object.keys(questions).filter(id => !isAnswer(questions[id], reply.answers[id]));
        if (missing.length) throw new Error(`TypeSafe left ${missing.length} questions without a valid answer: ${missing.slice(0, 3).join(', ')}.`);
        const tokens = reply.usage?.input_tokens ?? 0;
        return { model: reply.model ?? MODEL, answers: reply.answers, tokens, dollars: tokens / 1e6 * DOLLARS_PER_MTOK };
      }
      if (!canRetry || tries >= retries) throw error;
      await new Promise(done => setTimeout(done, Math.min(10_000, wait || pause * 2 ** tries)));
    }
  };
}
