/** What `dash start` was given: a Linear issue, or a GitHub PR. */
export type StoryRef =
  | { kind: 'linear'; identifier: string }
  | { kind: 'github'; host: string; owner: string; name: string; number: number };

export const REF_FORMATS =
  'a Linear id (ENG-123), a PR (owner/repo#42), or a linear.app or github.com link to one';

const LINEAR_ID = /^([A-Za-z][A-Za-z0-9]*)-(\d+)$/;
const PR_REF = /^([A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)\/([A-Za-z0-9._-]+)#(\d+)$/;

/** The story `text` names, or undefined when it is none of the formats. */
export function parseRef(text: string): StoryRef | undefined {
  const value = text.trim();
  const linear = LINEAR_ID.exec(value);
  if (linear) return { kind: 'linear', identifier: `${linear[1]!.toUpperCase()}-${linear[2]}` };
  const pr = PR_REF.exec(value);
  if (pr) {
    return {
      kind: 'github',
      host: 'github.com',
      owner: pr[1]!,
      name: pr[2]!,
      number: Number(pr[3]),
    };
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return undefined;
  const parts = url.pathname.split('/').filter(Boolean);
  const host = url.hostname.toLowerCase();
  // https://linear.app/<workspace>/issue/ENG-123/<slug>
  if (host === 'linear.app' && parts[1] === 'issue' && parts[2] && LINEAR_ID.test(parts[2])) {
    return { kind: 'linear', identifier: parts[2].toUpperCase() };
  }
  // https://github.com/<owner>/<repo>/pull/<n>[/files]
  if (parts.length >= 4 && parts[2] === 'pull' && /^\d+$/.test(parts[3]!)) {
    const ref = `${parts[0]}/${parts[1]}#${parts[3]}`;
    const parsed = PR_REF.exec(ref);
    if (parsed) {
      return {
        kind: 'github',
        host,
        owner: parsed[1]!,
        name: parsed[2]!,
        number: Number(parsed[3]),
      };
    }
  }
  return undefined;
}
