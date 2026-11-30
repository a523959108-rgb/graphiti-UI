const PEM = /-----BEGIN [A-Z0-9 ]+-----[\s\S]*?-----END [A-Z0-9 ]+-----/g;
const AUTH_SCHEME = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi;
const SK_TOKEN = /\b(?:sk|rk)-[A-Za-z0-9_-]{6,}\b/g;
const JSON_SECRET =
  /("(?:[^"\\]|\\.)*(?:api[_-]?key|apikey|secret|token|password|credential|authorization)(?:[^"\\]|\\.)*")(\s*:\s*)"(?:[^"\\]|\\.)*"/gi;
const SENSITIVE_NAME =
  "(?:api[_-]?key|apikey|secret|token|password|credential|authorization)";
const ASSIGNMENT = new RegExp(
  `\\b((?:[A-Za-z_][A-Za-z0-9_.-]*)?${SENSITIVE_NAME}[A-Za-z0-9_.-]*)(\\s*[=:]\\s*)(?:"((?:[^"\\\\]|\\\\.)*)"|'((?:[^'\\\\]|\\\\.)*)'|([^\\s,;'"\\\\]+))`,
  "gi",
);

const SENSITIVE_KEY =
  /(api[_-]?key|apikey|secret|token|password|credential|authorization)/i;

const SENSITIVE_FIELD =
  /(embedding|api[_-]?key|apikey|secret|token|password|credential|authorization)/i;

function redactAssignments(input: string): string {
  return input.replace(
    ASSIGNMENT,
    (
      full,
      key: string,
      sep: string,
      doubleQuoted: string | undefined,
      singleQuoted: string | undefined,
      bare: string | undefined,
    ) => {
      if (!SENSITIVE_KEY.test(key)) return full;
      const value = doubleQuoted ?? singleQuoted ?? bare ?? "";
      if (value === "[已隐藏]" || /^(bearer|basic)$/i.test(value)) return full;
      if (doubleQuoted !== undefined) return `${key}${sep}"[已隐藏]"`;
      if (singleQuoted !== undefined) return `${key}${sep}'[已隐藏]'`;
      return `${key}${sep}[已隐藏]`;
    },
  );
}

/** 抹掉密钥、令牌和 PEM。普通句子里的等号保持原样。 */
export function redact(input: string): string {
  return redactAssignments(
    input
      .replace(PEM, "[已隐藏]")
      .replace(AUTH_SCHEME, "$1 [已隐藏]")
      .replace(SK_TOKEN, "[已隐藏]")
      .replace(JSON_SECRET, `$1$2"[已隐藏]"`),
  );
}

export function isSensitiveField(key: string): boolean {
  return SENSITIVE_FIELD.test(key);
}

/** 递归删掉嵌入与密钥字段，并把字符串值脱敏。 */
export function stripSensitive(value: unknown): unknown {
  if (typeof value === "string") return redact(value);
  if (Array.isArray(value)) return value.map((item) => stripSensitive(item));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(value)) {
      if (isSensitiveField(key)) continue;
      out[key] = stripSensitive(inner);
    }
    return out;
  }
  return value;
}
