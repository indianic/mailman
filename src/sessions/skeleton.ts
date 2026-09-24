import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { SessionMeta } from './index.js';

/**
 * Turns one transcript into a compact, scrubbed skeleton a model can read.
 *
 * The reduction that makes this viable: every tool RESULT is dropped. Results
 * are both the overwhelming majority of a transcript's bytes (file reads,
 * command output, search hits) and the place pasted secrets and `.env`
 * contents actually land. What survives is intent — the user's prompts, a
 * truncated line of each reply, and the NAME + TARGET of each tool call —
 * which is what a summary is written from anyway.
 *
 * In practice this takes a 38 MB session to a few KB.
 */

export interface SkeletonTurn {
  role: 'user' | 'assistant';
  text: string;
  /** Tool calls made in this assistant turn, as "Edit src/foo.ts". */
  tools?: string[];
}

export interface SessionSkeleton {
  meta: SessionMeta;
  turns: SkeletonTurn[];
  /** Distinct paths passed to Edit/Write/NotebookEdit. */
  filesTouched: string[];
  /** Commit subjects taken from `git commit -m` calls. */
  commits: string[];
  /** Tool name → call count, for a cheap "what kind of session was this". */
  toolCounts: Record<string, number>;
  userPrompts: number;
  /** True when the caps below dropped content. */
  truncated: boolean;
}

export interface SkeletonOptions {
  /** Max user prompt characters kept per turn. */
  maxPromptChars?: number;
  /** Max assistant reply characters kept per turn. */
  maxReplyChars?: number;
  /** Max turns kept; the middle is dropped, keeping the start and the end. */
  maxTurns?: number;
  /** Skip redaction. Off by default and never exposed over MCP. */
  raw?: boolean;
}

const DEFAULTS = {
  maxPromptChars: 600,
  maxReplyChars: 300,
  maxTurns: 80,
};

// redact() runs on whole prompts, before any cap, so every rule has to stay
// linear on long hostile input: repeats are bounded, and a rule whose run
// can start at every character is anchored with a lookbehind.

// A secret value after `=` or `:`: a whole quoted string (a passphrase can
// hold spaces), else a run up to whitespace or punctuation. The lookaheads
// stop it re-redacting a placeholder, or the "Bearer"/"Basic" word, that a
// rule above already handled.
const NOT_DONE = String.raw`(?!["']?\[redacted)(?!["']?(?:Bearer|Basic)\b)`;
const VALUE = (minUnquoted: number): string =>
  String.raw`("[^"\n]{0,1024}"|'[^'\n]{0,1024}'|[^\s"',;}]{${minUnquoted},})`;

/**
 * Shapes that are secrets regardless of surrounding context. Ordered
 * longest/most-specific first so a private key block isn't first mangled by
 * a narrower rule.
 *
 * This is a safety net, not a guarantee — the real protection is that tool
 * results never reach here, plus draft_email's mandatory preview before
 * anything is sent.
 */
const SECRET_PATTERNS: Array<[RegExp, string]> = [
  // A key with no END line — cut off by the host, or pasted in part — takes
  // the second branch: nothing after the BEGIN line can be told apart from
  // key material, so it all goes.
  [
    /-----BEGIN [A-Z ]{0,40}PRIVATE KEY-----(?:[\s\S]*?-----END [A-Z ]{0,40}PRIVATE KEY-----|[\s\S]*)/g,
    '[redacted:private-key]',
  ],
  [/(?<![A-Za-z0-9_-])ey[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, '[redacted:jwt]'],
  [/\bsk-[A-Za-z0-9_-]{16,}/g, '[redacted:api-key]'],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}/g, '[redacted:github-token]'],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}/g, '[redacted:github-token]'],
  [/\bxox[baprs]-[A-Za-z0-9-]{10,}/g, '[redacted:slack-token]'],
  [/\bAKIA[0-9A-Z]{16}\b/g, '[redacted:aws-key]'],
  [/\bAIza[0-9A-Za-z_-]{30,}\b/g, '[redacted:google-key]'],
  [/\bGOCSPX-[A-Za-z0-9_-]{10,}/g, '[redacted:google-secret]'],
  [/\bya29\.[A-Za-z0-9_-]{20,}/g, '[redacted:google-token]'],
  [/\b1\/\/[A-Za-z0-9_-]{20,}/g, '[redacted:google-token]'],
  [/\bnpm_[A-Za-z0-9]{30,}\b/g, '[redacted:npm-token]'],
  // `Bearer xyz` / `Basic dXNlcjpwYXNz` — must run before the assignment
  // rules below, which would otherwise consume the word "Bearer" as the value
  // and leave the real token sitting in the clear right after it. Basic needs
  // a digit, `+`, `/` or `=` so "Basic authentication" survives, unless it
  // follows an Authorization header.
  [/\bBearer\s+([A-Za-z0-9._~+/=-]{12,})/gi, 'Bearer [redacted]'],
  [/\b(authorization["']?\s*[:=]\s*["']?)Basic\s+[A-Za-z0-9+/]{4,}={0,2}/gi, '$1Basic [redacted]'],
  [/\b[Bb]asic\s+(?=[A-Za-z0-9+/]*[0-9+/=])[A-Za-z0-9+/]{8,}={0,2}/g, 'Basic [redacted]'],
  // `postgres://user:pw@host` — the password goes, the user and host stay.
  [/\b([a-z][a-z0-9+.-]{0,31}:\/\/)([^\s:@/]{1,256}):(?!\[redacted)([^\s@/]{1,256})@/gi, '$1$2:[redacted]@'],
  // `git@github.com:org/repo` is an SSH remote and `icon@2x.png` a file, not
  // people: skip `git@` and domains that start with a digit.
  [
    /(?<![A-Za-z0-9._%+-])(?!git@)[A-Za-z0-9._%+-]{1,64}@[A-Za-z][A-Za-z0-9-]{0,62}(?:\.[A-Za-z0-9-]{1,63}){0,8}\.[A-Za-z]{2,24}\b/g,
    '[redacted:email]',
  ],
  // A Google app password: 16 lowercase letters, usually in groups of four.
  // Only right after the word "password" — four 4-letter words are ordinary
  // English ("that will make this work").
  [
    /\b((?:[Aa]pp[\s_-]?)?[Pp]ass(?:word|code)s?|[Pp]wd)\b(\s{0,3}(?:is\s{1,3})?[:=]?\s{0,3}["']?)[a-z]{4}([ -]?)[a-z]{4}\3[a-z]{4}\3[a-z]{4}\b/g,
    '$1$2[redacted:app-password]',
  ],
  // Env style: `DB_PASSWORD=…`, `GITHUB_TOKEN=…`, `MAILMAN_PASS=…`. Upper case
  // only, which is what keeps it clear of prose ("tests pass: 467/468").
  [
    new RegExp(
      String.raw`\b(?=[A-Z0-9_]{0,80}?(?:PASS|PWD|SECRET|TOKEN|KEY|CREDENTIAL))([A-Z0-9_]{1,80})(\s*[:=]\s*)${NOT_DONE}${VALUE(3)}`,
      'g',
    ),
    '$1$2[redacted]',
  ],
  // Assignment form: `password=hunter2`, `db_password: …`, `"api_key": "abc…"`.
  //
  // An explicit `=` or `:` is required. An earlier version accepted bare
  // whitespace, which redacted ordinary English the moment a prompt used one
  // of these words as a noun — "fix the release script token handling"
  // became "…token [redacted]". Session prompts talk about tokens and
  // passwords constantly, so the looser rule destroyed real content.
  // The name may carry a prefix (`db_`, `x-`); `\b` alone never matched
  // between `_` and a letter.
  [
    new RegExp(
      String.raw`\b((?:[A-Za-z0-9]{1,32}[_-]){0,6}(?:password|passwd|passphrase|secret|token|api[_-]?key|access[_-]?key|secret[_-]?key|private[_-]?key|client[_-]?secret|authorization|(?:access|refresh|id|auth)[_-]?token))(["']?\s*[:=]\s*)${NOT_DONE}${VALUE(6)}`,
      'gi',
    ),
    '$1$2[redacted]',
  ],
];

/** Scrub known secret shapes and shorten the home directory to `~`. */
export function redact(text: string): string {
  let out = text;
  for (const [pattern, replacement] of SECRET_PATTERNS) {
    out = out.replace(pattern, replacement);
  }
  const home = os.homedir();
  if (home && home.length > 1) {
    out = out.split(home).join('~');
  }
  return out;
}

function squash(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

/** The one argument that says what a tool call was aimed at. */
function toolTarget(name: string, input: Record<string, unknown>, scrub: (t: string) => string): string {
  const first = (...keys: string[]): string => {
    for (const k of keys) {
      const v = input[k];
      if (typeof v === 'string' && v.trim()) return v.trim();
    }
    return '';
  };
  const target = first('file_path', 'path', 'notebook_path', 'command', 'pattern', 'query', 'url', 'prompt');
  return target ? squash(scrub(target), 120) : '';
}

const COMMIT_SUBJECT_RE = /git\s+commit\b[\s\S]*?-m\s*(?:"((?:[^"\\]|\\.)*)"|'([^']*)')/;

/** Extract the subject line of a `git commit -m "…"` invocation, if present. */
export function commitSubject(command: string): string | null {
  const m = COMMIT_SUBJECT_RE.exec(command);
  if (!m) return null;
  const raw = (m[1] ?? m[2] ?? '').replace(/\\"/g, '"');
  const subject = raw.split('\n')[0].trim();
  return subject || null;
}

interface ContentBlock {
  type?: string;
  text?: string;
  name?: string;
  input?: Record<string, unknown>;
}

export async function extractSkeleton(meta: SessionMeta, options: SkeletonOptions = {}): Promise<SessionSkeleton> {
  const maxPromptChars = options.maxPromptChars ?? DEFAULTS.maxPromptChars;
  const maxReplyChars = options.maxReplyChars ?? DEFAULTS.maxReplyChars;
  const maxTurns = options.maxTurns ?? DEFAULTS.maxTurns;

  const turns: SkeletonTurn[] = [];
  const filesTouched = new Set<string>();
  const commits: string[] = [];
  const toolCounts: Record<string, number> = {};
  let userPrompts = 0;
  let truncated = false;
  // Redact BEFORE any cap cuts the text: a cut can split a secret (a key
  // block losing its END line, a token losing its tail) so no rule matches.
  const scrub = (t: string): string => (options.raw ? t : redact(t));

  const stream = fs.createReadStream(meta.file, { encoding: 'utf8' });
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });

  try {
    for await (const line of rl) {
      if (line.length < 8) continue;
      const isUser = line.includes('"type":"user"');
      const isAssistant = line.includes('"type":"assistant"');
      if (!isUser && !isAssistant) continue;

      let rec: Record<string, unknown>;
      try {
        rec = JSON.parse(line) as Record<string, unknown>;
      } catch {
        continue;
      }
      // Sub-agent transcripts are interleaved into the same file; their
      // internal chatter isn't what the user did.
      if (rec.isSidechain === true) continue;

      const message = rec.message as { role?: string; content?: unknown } | undefined;
      const content = message?.content;

      if (rec.type === 'user') {
        // A string content is a real prompt; an array is a tool_result
        // envelope, which is exactly what this pass exists to drop.
        if (typeof content !== 'string') continue;
        const text = squash(scrub(content), maxPromptChars);
        if (!text) continue;
        userPrompts++;
        turns.push({ role: 'user', text });
        continue;
      }

      if (rec.type !== 'assistant' || !Array.isArray(content)) continue;
      const blocks = content as ContentBlock[];
      const texts: string[] = [];
      const tools: string[] = [];
      for (const block of blocks) {
        if (block.type === 'text' && typeof block.text === 'string') {
          texts.push(block.text);
        } else if (block.type === 'tool_use' && typeof block.name === 'string') {
          const name = block.name;
          const input = (block.input ?? {}) as Record<string, unknown>;
          toolCounts[name] = (toolCounts[name] ?? 0) + 1;

          const filePath = input.file_path ?? input.notebook_path;
          if ((name === 'Edit' || name === 'Write' || name === 'NotebookEdit') && typeof filePath === 'string') {
            filesTouched.add(filePath);
          }
          if (name === 'Bash' && typeof input.command === 'string') {
            const subject = commitSubject(input.command);
            if (subject) commits.push(subject);
          }
          const target = toolTarget(name, input, scrub);
          tools.push(target ? `${name} ${target}` : name);
        }
      }
      const text = squash(scrub(texts.join(' ')), maxReplyChars);
      if (!text && tools.length === 0) continue;
      turns.push({ role: 'assistant', text, ...(tools.length ? { tools } : {}) });
    }
  } finally {
    rl.close();
    stream.destroy();
  }

  // Keep the opening (what was asked) and the close (what was concluded);
  // the middle of a long session is where the repetition lives.
  let kept = turns;
  if (turns.length > maxTurns) {
    truncated = true;
    const head = Math.ceil(maxTurns * 0.6);
    kept = [...turns.slice(0, head), ...turns.slice(turns.length - (maxTurns - head))];
  }

  return {
    meta,
    turns: kept,
    filesTouched: [...filesTouched].map((f) => scrub(shortenPath(f, meta.projectPath))).sort(),
    commits: commits.map(scrub),
    toolCounts,
    userPrompts,
    truncated,
  };
}

/** Repo-relative when the file is inside the session's project, else `~`-shortened. */
function shortenPath(file: string, projectPath: string): string {
  if (projectPath && file.startsWith(projectPath)) {
    const rel = path.relative(projectPath, file);
    if (rel && !rel.startsWith('..')) return rel;
  }
  return file;
}

/**
 * Mechanical digest — the CLI's output, and the header the MCP path hands to
 * Claude. Deliberately a list of facts, never prose: no model runs here.
 */
function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

export function renderDigest(skeletons: SessionSkeleton[]): string {
  const lines: string[] = [];
  for (const s of skeletons) {
    const date = s.meta.startedAt ? s.meta.startedAt.slice(0, 10) : 'unknown date';
    lines.push(`## ${s.meta.title}`);
    lines.push(`${s.meta.project} · ${date} · ${plural(s.meta.messages, 'record')} · ${plural(s.userPrompts, 'prompt')}`);
    if (s.meta.gitBranch) lines.push(`branch: ${s.meta.gitBranch}`);
    lines.push('');

    if (s.filesTouched.length) {
      lines.push(`files touched (${s.filesTouched.length}):`);
      for (const f of s.filesTouched) lines.push(`  - ${f}`);
      lines.push('');
    }
    if (s.commits.length) {
      lines.push(`commits (${s.commits.length}):`);
      for (const c of s.commits) lines.push(`  - ${c}`);
      lines.push('');
    }
    const tools = Object.entries(s.toolCounts).sort((a, b) => b[1] - a[1]);
    if (tools.length) {
      lines.push(`tools: ${tools.map(([n, c]) => `${n}×${c}`).join(', ')}`);
      lines.push('');
    }
    if (s.truncated) {
      lines.push('(long session — middle turns omitted)');
      lines.push('');
    }
  }
  return lines.join('\n').trimEnd();
}
