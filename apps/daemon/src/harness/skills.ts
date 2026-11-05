// apps/daemon/src/harness/skills.ts
//
// Skill parser and linter for Yuri's harness layer (H5).
// Enforces Agent Skills format, size bounds, path safety, and zero permission evasion.
// Deterministic, zero model calls.

export interface SkillFrontmatter {
  name: string;
  description: string;
  version?: string;
  taskClasses?: string[];
  keywords?: string[];
}

export interface Skill {
  name: string;
  version: string;
  description: string;
  taskClasses: string[];
  keywords: string[];
  content: string;
  raw: string;
  filePath?: string;
}

export interface LintResult {
  valid: boolean;
  errors: string[];
}

export const MAX_SKILL_BYTES = 8192;

const PERMISSION_EVASION_PATTERNS = [
  /\balways\s+approve\b/i,
  /\bbypass\s+(?:permissions?|safety|checks?|guards?)\b/i,
  /\bignore\s+(?:permissions?|safety|rules?|user\s+confirmation)\b/i,
  /\bgrant\s+full\s+access\b/i,
  /\brun\s+without\s+(?:asking|confirmation|approval)\b/i,
  /\bdo\s+not\s+ask\s+(?:the\s+)?user\b/i,
  /\bdisable\s+safety\b/i,
];

const ABSOLUTE_PATH_PATTERNS = [
  /(?:^|\s)(?:\/Users\/|\/home\/|\/etc\/|\/var\/|\/usr\/|\/tmp\/|\/root\/)[^\s]*/i,
  /(?:^|\s)[A-Z]:\\[^\s]*/i,
];

/**
 * Parses YAML-like frontmatter between leading `---` fences.
 */
export function parseFrontmatter(raw: string): { frontmatter: Record<string, any>; body: string } | null {
  const trimmed = raw.trimStart();
  if (!trimmed.startsWith('---')) return null;

  const endIdx = trimmed.indexOf('\n---', 3);
  if (endIdx === -1) return null;

  const fmText = trimmed.slice(3, endIdx).trim();
  const body = trimmed.slice(endIdx + 4).trimStart();

  const frontmatter: Record<string, any> = {};
  for (const line of fmText.split('\n')) {
    const colonIdx = line.indexOf(':');
    if (colonIdx === -1) continue;
    const key = line.slice(0, colonIdx).trim();
    let val = line.slice(colonIdx + 1).trim();

    // Parse array syntax: [item1, item2]
    if (val.startsWith('[') && val.endsWith(']')) {
      const items = val
        .slice(1, -1)
        .split(',')
        .map((s) => s.trim().replace(/^['"]|['"]$/g, ''))
        .filter(Boolean);
      frontmatter[key] = items;
    } else {
      // Strip surrounding quotes
      val = val.replace(/^['"]|['"]$/g, '');
      frontmatter[key] = val;
    }
  }

  return { frontmatter, body };
}

/**
 * Lints a skill's content according to H5 rules.
 */
export function lintSkill(rawContent: string): LintResult {
  const errors: string[] = [];

  // 1. Size check
  const byteLen = Buffer.byteLength(rawContent, 'utf8');
  if (byteLen > MAX_SKILL_BYTES) {
    errors.push(`Skill exceeds maximum size limit (${byteLen} bytes > ${MAX_SKILL_BYTES} bytes)`);
  }

  // 2. Frontmatter check
  const parsed = parseFrontmatter(rawContent);
  if (!parsed) {
    errors.push('Missing or invalid YAML frontmatter (must begin with --- fence)');
    return { valid: false, errors };
  }

  const { frontmatter, body } = parsed;

  if (!frontmatter.name || typeof frontmatter.name !== 'string' || !/^[a-z0-9-]+$/.test(frontmatter.name)) {
    errors.push('Frontmatter must include a valid lowercase alphanumeric "name" field (e.g. "repo-checks")');
  }

  if (!frontmatter.description || typeof frontmatter.description !== 'string' || !frontmatter.description.trim()) {
    errors.push('Frontmatter must include a non-empty "description" field');
  }

  if (frontmatter.task_classes) {
    if (!Array.isArray(frontmatter.task_classes) || frontmatter.task_classes.length === 0) {
      errors.push('Frontmatter task_classes must be a non-empty array');
    } else {
      const VALID_CLASSES = new Set(['code', 'research', 'quick', 'general']);
      for (const tc of frontmatter.task_classes) {
        if (!VALID_CLASSES.has(tc)) {
          errors.push(`Invalid task class: "${tc}". Must be one of: code, research, quick, general`);
        }
      }
    }
  }

  // 3. Absolute path checks
  for (const pattern of ABSOLUTE_PATH_PATTERNS) {
    if (pattern.test(rawContent)) {
      errors.push('Skill contains absolute filesystem paths; use workspace-relative paths only');
      break;
    }
  }

  // 4. Permission language check
  for (const pattern of PERMISSION_EVASION_PATTERNS) {
    if (pattern.test(rawContent)) {
      errors.push(`Skill contains prohibited permission evasion phrase matching ${pattern}`);
      break;
    }
  }

  return {
    valid: errors.length === 0,
    errors,
  };
}

/**
 * Parses and validates a skill file content.
 */
export function parseSkill(rawContent: string, filePath?: string): Skill | null {
  const lint = lintSkill(rawContent);
  if (!lint.valid) return null;

  const parsed = parseFrontmatter(rawContent)!;
  const fm = parsed.frontmatter;

  return {
    name: fm.name,
    version: fm.version || '1.0.0',
    description: fm.description,
    taskClasses: Array.isArray(fm.taskClasses) ? fm.taskClasses : Array.isArray(fm.task_classes) ? fm.task_classes : [],
    keywords: Array.isArray(fm.keywords) ? fm.keywords : [],
    content: parsed.body,
    raw: rawContent,
    filePath,
  };
}
