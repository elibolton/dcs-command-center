/**
 * A data-only reader for Lua files that consist of assignments of literal values, such as Foothold's
 * save files (`zonePersistance["zones"]["Khasab"] = { ["side"]=2, ... }`).
 *
 * It never executes anything: it accepts only `name[key][key] = <literal>` statements whose values
 * are strings, numbers, booleans, nil and table constructors. Anything else (function calls,
 * operators, variables on the right-hand side) is a parse error.
 */

export type LuaValue = string | number | boolean | null | LuaTable;
/** Lua tables become plain objects; integer keys become their decimal string ("1", "2", ...). */
export interface LuaTable {
  [key: string]: LuaValue;
}

export class LuaDataError extends Error {}

const MAX_DEPTH = 64;

class Reader {
  private i = 0;
  constructor(private readonly s: string) {}

  fail(msg: string): never {
    const line = this.s.slice(0, this.i).split('\n').length;
    throw new LuaDataError(`${msg} at line ${line}`);
  }

  skip(): void {
    const s = this.s;
    for (;;) {
      const c = s.charCodeAt(this.i);
      if (c === 32 || c === 9 || c === 10 || c === 13 || c === 0xfeff) {
        this.i++;
      } else if (c === 45 && s.charCodeAt(this.i + 1) === 45) {
        // -- comment, or --[[ long comment ]] / --[==[ ... ]==]
        this.i += 2;
        const long = /^\[(=*)\[/.exec(s.slice(this.i, this.i + 64));
        if (long) {
          const close = `]${long[1]}]`;
          const end = s.indexOf(close, this.i + long[0].length);
          this.i = end < 0 ? s.length : end + close.length;
        } else {
          const nl = s.indexOf('\n', this.i);
          this.i = nl < 0 ? s.length : nl + 1;
        }
      } else if (c === 59) {
        this.i++; // stray ';' between statements
      } else {
        return;
      }
    }
  }

  eof(): boolean {
    this.skip();
    return this.i >= this.s.length;
  }

  peek(): string {
    this.skip();
    return this.s[this.i] ?? '';
  }

  expect(ch: string): void {
    if (this.peek() !== ch) this.fail(`Expected '${ch}'`);
    this.i++;
  }

  name(): string {
    this.skip();
    const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(this.s.slice(this.i, this.i + 256));
    if (!m) this.fail('Expected a name');
    this.i += m[0].length;
    return m[0];
  }

  string(): string {
    const s = this.s;
    const q = s[this.i];
    if (q === '[') {
      const m = /^\[(=*)\[/.exec(s.slice(this.i, this.i + 64));
      if (!m) this.fail('Bad long string');
      const close = `]${m[1]}]`;
      const start = this.i + m[0].length;
      const end = s.indexOf(close, start);
      if (end < 0) this.fail('Unterminated long string');
      this.i = end + close.length;
      const body = s.slice(start, end);
      return body.startsWith('\r\n') ? body.slice(2) : body.startsWith('\n') ? body.slice(1) : body;
    }
    this.i++;
    let out = '';
    for (;;) {
      const c = s[this.i++];
      if (c === undefined) this.fail('Unterminated string');
      if (c === q) return out;
      if (c === '\n') this.fail('Newline in string');
      if (c !== '\\') {
        out += c;
        continue;
      }
      const e = s[this.i++];
      switch (e) {
        case 'n': out += '\n'; break;
        case 't': out += '\t'; break;
        case 'r': out += '\r'; break;
        case 'a': out += '\x07'; break;
        case 'b': out += '\b'; break;
        case 'f': out += '\f'; break;
        case 'v': out += '\v'; break;
        case '\\': out += '\\'; break;
        case '"': out += '"'; break;
        case "'": out += "'"; break;
        case '\r':
          if (s[this.i] === '\n') this.i++;
          out += '\n';
          break;
        case '\n': out += '\n'; break; // %q writes a newline as backslash + newline
        default: {
          const d = /^\d{1,3}/.exec(s.slice(this.i - 1, this.i + 2));
          if (!d) this.fail(`Bad escape \\${e}`);
          this.i += d[0].length - 1;
          out += String.fromCharCode(Number(d[0]));
        }
      }
    }
  }

  number(): number {
    const m = /^-?\s*(0[xX][0-9a-fA-F]+|(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?)/.exec(this.s.slice(this.i, this.i + 64));
    if (!m) this.fail('Bad number');
    this.i += m[0].length;
    const v = Number(m[0].replace(/\s+/g, ''));
    if (!Number.isFinite(v)) this.fail('Bad number');
    return v;
  }

  value(depth: number): LuaValue {
    if (depth > MAX_DEPTH) this.fail('Nested too deeply');
    const c = this.peek();
    if (c === '{') return this.table(depth + 1);
    if (c === '"' || c === "'" || (c === '[' && /^\[=*\[/.test(this.s.slice(this.i, this.i + 64)))) return this.string();
    if (c === '-' || c === '.' || (c >= '0' && c <= '9')) return this.number();
    const word = this.name();
    if (word === 'true') return true;
    if (word === 'false') return false;
    if (word === 'nil') return null;
    return this.fail(`Unsupported value '${word}'`);
  }

  key(depth: number): string {
    const v = this.value(depth);
    if (typeof v === 'string') return v;
    if (typeof v === 'number') return String(v);
    if (typeof v === 'boolean') return String(v);
    return this.fail('Unsupported table key');
  }

  table(depth: number): LuaTable {
    this.expect('{');
    const t: LuaTable = Object.create(null);
    let n = 1;
    for (;;) {
      const c = this.peek();
      if (c === '}') {
        this.i++;
        return t;
      }
      if (c === '[' && !/^\[=*\[/.test(this.s.slice(this.i, this.i + 64))) {
        this.i++;
        const k = this.key(depth);
        this.expect(']');
        this.expect('=');
        const v = this.value(depth);
        if (v !== null) t[k] = v;
      } else if (/[A-Za-z_]/.test(c) && /^[A-Za-z_][A-Za-z0-9_]*\s*=(?!=)/.test(this.s.slice(this.i, this.i + 300))) {
        const k = this.name();
        this.expect('=');
        const v = this.value(depth);
        if (v !== null) t[k] = v;
      } else {
        const v = this.value(depth);
        if (v !== null) t[String(n)] = v;
        n++;
      }
      const sep = this.peek();
      if (sep === ',' || sep === ';') this.i++;
      else if (sep !== '}') this.fail("Expected ',' or '}'");
    }
  }

  /** `name[key]...[key] = value` (also `local name = value`) */
  statement(globals: LuaTable): void {
    let base = this.name();
    if (base === 'local') base = this.name();
    const path: string[] = [];
    while (this.peek() === '[') {
      this.i++;
      path.push(this.key(0));
      this.expect(']');
    }
    this.expect('=');
    const v = this.value(0);
    if (path.length === 0) {
      if (v === null) delete globals[base];
      else globals[base] = v;
      return;
    }
    let target = globals[base];
    if (!isTable(target)) this.fail(`Assignment into undefined table '${base}'`);
    for (let k = 0; k < path.length - 1; k++) {
      const next: LuaValue | undefined = target[path[k]];
      if (!isTable(next)) this.fail(`Assignment into undefined table '${base}[${path.slice(0, k + 1).join('][')}]'`);
      target = next;
    }
    const last = path[path.length - 1];
    if (v === null) delete target[last];
    else target[last] = v;
  }
}

export function isTable(v: unknown): v is LuaTable {
  return typeof v === 'object' && v !== null;
}

/** Parses a data-only Lua file and returns the globals it assigns. Throws LuaDataError on anything else. */
export function parseLuaData(text: string): LuaTable {
  const r = new Reader(text);
  const globals: LuaTable = Object.create(null);
  while (!r.eof()) r.statement(globals);
  return globals;
}

export function num(v: LuaValue | undefined): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}

export function str(v: LuaValue | undefined): string | undefined {
  return typeof v === 'string' ? v : undefined;
}
