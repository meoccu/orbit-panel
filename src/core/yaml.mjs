/**
 * Minimal, zero-dependency, spec-safe YAML serializer (L0 pure module).
 *
 * Replaces ad-hoc string concatenation so Clash / Mihomo configs never emit
 * malformed YAML, never lose nested objects inside arrays, and always quote
 * IPv6 addresses (colons) and reserved scalar literals safely.
 */

const RESERVED_SCALAR = /^(true|false|yes|no|on|off|y|n|null|~)$/i;
const NUMERIC_SCALAR = /^[+-]?((\d[\d_]*(\.[\d_]*)?|\.\d+)([eE][+-]?\d+)?|0x[0-9a-fA-F_]+|0o[0-7_]+|\.inf|\.nan)$/i;
const UNSAFE_CHAR = /[:#\[\]{}&*!|>'"%@`,?\n\r\t\\]|[^\x20-\x7e]/;
const SAFE_KEY = /^[A-Za-z0-9_.-]+$/;

export function quoteYamlString(value) {
  return JSON.stringify(String(value ?? ''));
}

export function formatYamlScalar(value) {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : 'null';
  const s = String(value);
  if (
    s === '' ||
    /^\s|\s$/.test(s) ||
    RESERVED_SCALAR.test(s) ||
    NUMERIC_SCALAR.test(s) ||
    UNSAFE_CHAR.test(s) ||
    /^[-?:](\s|$)/.test(s)
  ) {
    return quoteYamlString(s);
  }
  return s;
}

function formatYamlKey(key) {
  const s = String(key);
  if (!s || !SAFE_KEY.test(s) || RESERVED_SCALAR.test(s)) return quoteYamlString(s);
  return s;
}

function isPlainObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function isShortScalarArray(arr) {
  if (!arr.length || arr.length > 6) return false;
  let totalLen = 0;
  for (const item of arr) {
    if (item !== null && typeof item === 'object') return false;
    totalLen += String(item ?? '').length;
  }
  return totalLen <= 60;
}

function renderValue(value, indent, { flowShortArrays = true } = {}) {
  if (value === null || value === undefined || typeof value !== 'object') {
    return formatYamlScalar(value);
  }
  if (Array.isArray(value)) {
    if (!value.length) return '[]';
    if (flowShortArrays && isShortScalarArray(value)) {
      return `[${value.map((x) => formatYamlScalar(x)).join(', ')}]`;
    }
    const pad = ' '.repeat(indent);
    const lines = [];
    for (const item of value) {
      if (isPlainObject(item)) {
        const entries = Object.entries(item).filter(([, v]) => v !== undefined);
        if (!entries.length) {
          lines.push(`${pad}- {}`);
          continue;
        }
        entries.forEach(([k, v], idx) => {
          const prefix = idx === 0 ? `${pad}- ` : `${pad}  `;
          const key = formatYamlKey(k);
          if (isPlainObject(v)) {
            const sub = Object.entries(v).filter(([, sv]) => sv !== undefined);
            if (!sub.length) lines.push(`${prefix}${key}: {}`);
            else {
              lines.push(`${prefix}${key}:`);
              lines.push(renderObject(v, indent + 4, { flowShortArrays }));
            }
          } else if (Array.isArray(v)) {
            if (!v.length) lines.push(`${prefix}${key}: []`);
            else if (flowShortArrays && isShortScalarArray(v)) {
              lines.push(`${prefix}${key}: [${v.map((x) => formatYamlScalar(x)).join(', ')}]`);
            } else {
              lines.push(`${prefix}${key}:`);
              lines.push(renderValue(v, indent + 4, { flowShortArrays: false }));
            }
          } else {
            lines.push(`${prefix}${key}: ${formatYamlScalar(v)}`);
          }
        });
      } else if (Array.isArray(item)) {
        if (!item.length) lines.push(`${pad}- []`);
        else {
          lines.push(`${pad}-`);
          lines.push(renderValue(item, indent + 2, { flowShortArrays }));
        }
      } else {
        lines.push(`${pad}- ${formatYamlScalar(item)}`);
      }
    }
    return lines.join('\n');
  }
  return renderObject(value, indent, { flowShortArrays });
}

function renderObject(obj, indent, opts) {
  const entries = Object.entries(obj).filter(([, v]) => v !== undefined);
  if (!entries.length) return `${' '.repeat(indent)}{}`;
  const pad = ' '.repeat(indent);
  const lines = [];
  for (const [k, v] of entries) {
    const key = formatYamlKey(k);
    if (isPlainObject(v)) {
      const sub = Object.entries(v).filter(([, sv]) => sv !== undefined);
      if (!sub.length) {
        lines.push(`${pad}${key}: {}`);
      } else {
        lines.push(`${pad}${key}:`);
        lines.push(renderObject(v, indent + 2, opts));
      }
    } else if (Array.isArray(v)) {
      if (!v.length) {
        lines.push(`${pad}${key}: []`);
      } else if (opts.flowShortArrays && isShortScalarArray(v) && indent > 0) {
        lines.push(`${pad}${key}: [${v.map((x) => formatYamlScalar(x)).join(', ')}]`);
      } else {
        lines.push(`${pad}${key}:`);
        lines.push(renderValue(v, indent + 2, opts));
      }
    } else {
      lines.push(`${pad}${key}: ${formatYamlScalar(v)}`);
    }
  }
  return lines.join('\n');
}

export function stringifyYaml(value, { flowShortArrays = true } = {}) {
  const out = renderValue(value, 0, { flowShortArrays });
  return out.endsWith('\n') ? out : `${out}\n`;
}
