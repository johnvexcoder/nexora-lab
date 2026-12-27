/**
 * Takes secrets out of text before it goes to an AI, wherever that runs. Log
 * lines and command output come from other programs, and some of them write
 * passwords there. Patterns can't find every secret, which is why the `logs`
 * scope and the switch for logs exist as well.
 */

const GONE = '[removed]';
/** A name whose value nobody should see. Looked for in names already found, so that no line can make this slow. */
const SECRET_NAME = /passw(?:or)?d|passwd|pwd|passphrase|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|client[_-]?key|credential|auth[_-]?key|session[_-]?id|cookie/i;
const VALUE = String.raw`"(?:[^"\\\r\n]|\\.)*"|'(?:[^'\\\r\n]|\\.)*'|[^\s"',;&}\])]+`;
/** password=…, "api_key": "…", TOKEN: … */
const ASSIGNED = new RegExp(String.raw`(?<![\w.-])([\w.-]+)(["']?[ \t]{0,8}(?:=>|[:=])[ \t]{0,8})(${VALUE})`, 'g');
/** --password hunter2 */
const OPTION = /(?<![\w.-])(--?[\w.-]+)[ \t]{1,8}(?!-)("[^"\r\n]*"|'[^'\r\n]*'|\S+)/g;

const RULES: Array<[RegExp, string]> = [
  [/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g, '[private key removed]'],
  // Authorization: Bearer abc, Proxy-Authorization: Basic abc
  [/\b((?:proxy-)?authorization["']?\s*[:=]\s*["']?)(?:(bearer|basic|digest|token|negotiate|pveapitoken=?)\s*)?[^\s"',;]+/gi, `$1$2 ${GONE}`],
  [/\b(bearer)\s+[A-Za-z0-9._~+/=-]{8,}/gi, `$1 ${GONE}`],
  [/\b(set-cookie|cookie)(["']?\s*:\s*)[^\r\n]+/gi, `$1$2${GONE}`],
  // JSON web tokens
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]*)?/g, GONE],
  // user:password@host
  [/\b([a-z][a-z0-9+.-]{0,20}:\/\/[^\s:/@"']{0,200}):[^\s/@"']{1,300}@/gi, `$1:${GONE}@`],
  // Keys that say what they are
  [/\b(?:sk-(?:ant-|proj-|or-)?[A-Za-z0-9_-]{16,}|xai-[A-Za-z0-9_-]{16,}|nvapi-[A-Za-z0-9_-]{16,}|gsk_[A-Za-z0-9]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_\w{20,}|glpat-[\w-]{16,}|xox[abeoprs]-[\w-]{10,}|hf_[A-Za-z0-9]{16,}|AIza[\w-]{30,}|(?:AKIA|ASIA)[A-Z0-9]{16}|npm_[A-Za-z0-9]{20,}|dckr_pat_[\w-]{16,}|nx[re]_[\w-]{16,}|hl_[a-f0-9]{16,}|tskey-[\w-]{10,})/g, GONE],
  // Discord, Slack and Telegram addresses that let anybody post
  [/(https:\/\/(?:discord(?:app)?\.com\/api\/webhooks|hooks\.slack\.com\/services)\/)[^\s"'<>]+/gi, `$1${GONE}`],
  [/\b(bot)?\d{8,10}:[A-Za-z0-9_-]{35}\b/g, GONE],
  // "password is hunter2"
  [/\b(passw(?:or)?d|passphrase|pin)( (?:is|was|for \S+ is))\s+\S+/gi, `$1$2 ${GONE}`],
];

export function redact(text: string): string {
  let out = text;
  for (const [pattern, instead] of RULES) out = out.replace(pattern, instead);
  return out
    .replace(ASSIGNED, (all: string, name: string, sign: string, value: string) => (SECRET_NAME.test(name) && value !== GONE ? `${name}${sign}${GONE}` : all))
    .replace(OPTION, (all: string, name: string) => (SECRET_NAME.test(name) ? `${name} ${GONE}` : all));
}

/** The same for every string in a value, names of fields left alone. */
export function redactAll<T>(value: T): T {
  if (typeof value === 'string') return redact(value) as T;
  if (Array.isArray(value)) return value.map(redactAll) as T;
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redactAll(v)])) as T;
  }
  return value;
}
