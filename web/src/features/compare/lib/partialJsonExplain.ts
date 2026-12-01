export interface PartialSpotlightExplain {
  title?: string;
  summary?: string;
  beforeSummary?: string;
  afterSummary?: string;
  differences?: string[];
  impact?: string;
  relatedFiles?: string[];
}

export interface PartialDiffHighlight {
  title?: string;
  whatChanged?: string;
  userImpact?: string;
  category?: string;
  relatedFiles?: string[];
}

export interface PartialDiffFileExplain {
  path?: string;
  summary?: string;
  why?: string;
  beforeLogic?: string;
  afterLogic?: string;
  impact?: string;
  reviewPoints?: string[];
}

export interface PartialDiffExplain {
  overview?: string;
  headline?: string;
  highlights?: PartialDiffHighlight[];
  attentionPoints?: string[];
  contractChanges?: string[];
  risks?: string[];
  files?: PartialDiffFileExplain[];
}

interface ParseStringResult {
  value: string;
  closed: boolean;
}

const HEX_RE = /^[0-9a-fA-F]{4}$/;

class PartialJsonParser {
  private readonly src: string;
  private pos = 0;

  constructor(src: string) {
    this.src = src;
  }

  private skipWs(): void {
    while (this.pos < this.src.length) {
      const ch = this.src.charCodeAt(this.pos);
      if (ch === 32 || ch === 9 || ch === 10 || ch === 13) {
        this.pos += 1;
      } else {
        break;
      }
    }
  }

  private peek(): string {
    return this.pos < this.src.length ? this.src[this.pos] : '';
  }

  parseRootObject(): Record<string, unknown> | null {
    this.skipWs();
    if (this.peek() !== '{') return null;
    const obj = this.parseObject();
    return obj;
  }

  private parseValue(): unknown {
    this.skipWs();
    if (this.pos >= this.src.length) return undefined;
    const ch = this.src[this.pos];
    if (ch === '"') return this.parseString().value;
    if (ch === '{') return this.parseObject();
    if (ch === '[') return this.parseArray();
    if (ch === 't') return this.parseKeyword('true', true);
    if (ch === 'f') return this.parseKeyword('false', false);
    if (ch === 'n') return this.parseKeyword('null', null);
    if (ch === '-' || (ch >= '0' && ch <= '9')) return this.parseNumber();
    return undefined;
  }

  private parseKeyword<T>(word: string, value: T): T | undefined {
    if (this.src.startsWith(word, this.pos)) {
      this.pos += word.length;
      return value;
    }
    this.pos = this.src.length;
    return undefined;
  }

  private parseNumber(): number | undefined {
    const start = this.pos;
    while (this.pos < this.src.length) {
      const ch = this.src[this.pos];
      if ((ch >= '0' && ch <= '9') || ch === '-' || ch === '+' || ch === '.' || ch === 'e' || ch === 'E') {
        this.pos += 1;
      } else {
        break;
      }
    }
    const token = this.src.slice(start, this.pos);
    if (!token || token === '-' || token.endsWith('.') || /[eE][+-]?$/.test(token)) {
      return undefined;
    }
    const num = Number(token);
    return Number.isFinite(num) ? num : undefined;
  }

  private parseString(): ParseStringResult {
    // 跳过起始双引号
    this.pos += 1;
    let out = '';
    while (this.pos < this.src.length) {
      const ch = this.src[this.pos];
      if (ch === '"') {
        this.pos += 1;
        return { value: out, closed: true };
      }
      if (ch === '\\') {
        if (this.pos + 1 >= this.src.length) {
          // 流在转义符处截断，等待下一分块
          this.pos = this.src.length;
          return { value: out, closed: false };
        }
        const esc = this.src[this.pos + 1];
        if (esc === 'u') {
          if (this.pos + 6 > this.src.length) {
            // \uXXXX 尚未完整抵达
            this.pos = this.src.length;
            return { value: out, closed: false };
          }
          const hex = this.src.slice(this.pos + 2, this.pos + 6);
          if (HEX_RE.test(hex)) {
            const codeUnit = Number.parseInt(hex, 16);
            // 若高代理项处于流末尾且尚未收到配对低代理项，暂不输出残缺字符
            if (codeUnit >= 0xd800 && codeUnit <= 0xdbff) {
              const afterHigh = this.pos + 6;
              if (afterHigh >= this.src.length) {
                this.pos = this.src.length;
                return { value: out, closed: false };
              }
              if (this.src.startsWith('\\u', afterHigh) && afterHigh + 6 > this.src.length) {
                this.pos = this.src.length;
                return { value: out, closed: false };
              }
            }
            out += String.fromCharCode(codeUnit);
            this.pos += 6;
            continue;
          }
          out += esc;
          this.pos += 2;
          continue;
        }
        switch (esc) {
          case '"':
            out += '"';
            break;
          case '\\':
            out += '\\';
            break;
          case '/':
            out += '/';
            break;
          case 'b':
            out += '\b';
            break;
          case 'f':
            out += '\f';
            break;
          case 'n':
            out += '\n';
            break;
          case 'r':
            out += '\r';
            break;
          case 't':
            out += '\t';
            break;
          default:
            out += esc;
            break;
        }
        this.pos += 2;
        continue;
      }
      out += ch;
      this.pos += 1;
    }
    return { value: out, closed: false };
  }

  private parseObject(): Record<string, unknown> {
    this.pos += 1; // '{'
    const obj: Record<string, unknown> = {};
    while (this.pos < this.src.length) {
      this.skipWs();
      const ch = this.peek();
      if (!ch || ch === '}') {
        if (ch === '}') this.pos += 1;
        break;
      }
      if (ch === ',') {
        this.pos += 1;
        continue;
      }
      if (ch !== '"') {
        // 遇到非预期 token，停止当前对象解析避免死循环
        break;
      }
      const keyRes = this.parseString();
      if (!keyRes.closed) {
        // 键名本身未闭合，不写入残缺 key
        break;
      }
      this.skipWs();
      if (this.peek() !== ':') {
        break;
      }
      this.pos += 1; // ':'
      this.skipWs();
      if (this.pos >= this.src.length) {
        break;
      }
      const val = this.parseValue();
      if (val !== undefined) {
        obj[keyRes.value] = val;
      }
      this.skipWs();
      if (this.peek() === ',') {
        this.pos += 1;
      } else if (this.peek() === '}') {
        this.pos += 1;
        break;
      }
    }
    return obj;
  }

  private parseArray(): unknown[] {
    this.pos += 1; // '['
    const arr: unknown[] = [];
    while (this.pos < this.src.length) {
      this.skipWs();
      const ch = this.peek();
      if (!ch || ch === ']') {
        if (ch === ']') this.pos += 1;
        break;
      }
      if (ch === ',') {
        this.pos += 1;
        continue;
      }
      const before = this.pos;
      const val = this.parseValue();
      if (val !== undefined) {
        arr.push(val);
      } else if (this.pos === before) {
        break;
      }
      this.skipWs();
      if (this.peek() === ',') {
        this.pos += 1;
      } else if (this.peek() === ']') {
        this.pos += 1;
        break;
      }
    }
    return arr;
  }
}

function stripJsonFence(raw: string): string {
  const trimmed = raw.trimStart();
  if (!trimmed) return '';
  if (trimmed.startsWith('```')) {
    const firstNl = trimmed.indexOf('\n');
    if (firstNl === -1) return '';
    return trimmed.slice(firstNl + 1).replace(/\s*```\s*$/, '');
  }
  return trimmed;
}

function parseRootJsonObject(raw: string): Record<string, unknown> | null {
  const cleaned = stripJsonFence(raw);
  if (!cleaned) return null;
  const braceIdx = cleaned.indexOf('{');
  if (braceIdx === -1) return null;
  const parser = new PartialJsonParser(cleaned.slice(braceIdx));
  return parser.parseRootObject();
}

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  return value.length > 0 ? value : undefined;
}

function stringList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const items = value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
  return items.length > 0 ? items : undefined;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * 从仍在流式传输中的 JSON 文本提取 SpotlightExplain 已抵达的局部字段。
 */
export function parsePartialSpotlightExplain(raw: string): PartialSpotlightExplain {
  const obj = parseRootJsonObject(raw);
  if (!obj) return {};

  const result: PartialSpotlightExplain = {};
  const title = nonEmptyString(obj.title);
  if (title) result.title = title;
  const summary = nonEmptyString(obj.summary);
  if (summary) result.summary = summary;
  const beforeSummary = nonEmptyString(obj.beforeSummary);
  if (beforeSummary) result.beforeSummary = beforeSummary;
  const afterSummary = nonEmptyString(obj.afterSummary);
  if (afterSummary) result.afterSummary = afterSummary;
  const differences = stringList(obj.differences);
  if (differences) result.differences = differences;
  const impact = nonEmptyString(obj.impact);
  if (impact) result.impact = impact;
  const relatedFiles = stringList(obj.relatedFiles);
  if (relatedFiles) result.relatedFiles = relatedFiles;
  return result;
}

export function hasPartialSpotlightContent(partial: PartialSpotlightExplain | null | undefined): boolean {
  if (!partial) return false;
  return Boolean(
    partial.title ||
      partial.summary ||
      partial.beforeSummary ||
      partial.afterSummary ||
      partial.impact ||
      (partial.differences && partial.differences.length > 0) ||
      (partial.relatedFiles && partial.relatedFiles.length > 0),
  );
}

function parseHighlightsList(value: unknown): PartialDiffHighlight[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: PartialDiffHighlight[] = [];
  for (const item of value) {
    if (!isPlainRecord(item)) continue;
    const entry: PartialDiffHighlight = {};
    const title = nonEmptyString(item.title);
    if (title) entry.title = title;
    const whatChanged = nonEmptyString(item.whatChanged);
    if (whatChanged) entry.whatChanged = whatChanged;
    const userImpact = nonEmptyString(item.userImpact);
    if (userImpact) entry.userImpact = userImpact;
    const category = nonEmptyString(item.category);
    if (category) entry.category = category;
    const relatedFiles = stringList(item.relatedFiles);
    if (relatedFiles) entry.relatedFiles = relatedFiles;
    if (entry.title || entry.whatChanged || entry.userImpact || entry.category) {
      out.push(entry);
    }
  }
  return out.length > 0 ? out : undefined;
}

function parseFilesList(value: unknown): PartialDiffFileExplain[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: PartialDiffFileExplain[] = [];
  for (const item of value) {
    if (!isPlainRecord(item)) continue;
    const entry: PartialDiffFileExplain = {};
    const path = nonEmptyString(item.path);
    if (path) entry.path = path;
    const summary = nonEmptyString(item.summary);
    if (summary) entry.summary = summary;
    const why = nonEmptyString(item.why);
    if (why) entry.why = why;
    const beforeLogic = nonEmptyString(item.beforeLogic);
    if (beforeLogic) entry.beforeLogic = beforeLogic;
    const afterLogic = nonEmptyString(item.afterLogic);
    if (afterLogic) entry.afterLogic = afterLogic;
    const impact = nonEmptyString(item.impact);
    if (impact) entry.impact = impact;
    const reviewPoints = stringList(item.reviewPoints);
    if (reviewPoints) entry.reviewPoints = reviewPoints;
    if (
      entry.path ||
      entry.summary ||
      entry.why ||
      entry.beforeLogic ||
      entry.afterLogic ||
      entry.impact
    ) {
      out.push(entry);
    }
  }
  return out.length > 0 ? out : undefined;
}

/**
 * 从仍在流式传输中的 JSON（或 Codex 纯文本概述）提取 DiffExplanation 已抵达的局部字段。
 * 同时兼容嵌套 `plainSummary.{headline,highlights,attentionPoints}` 与顶层字段结构。
 */
export function parsePartialDiffExplain(raw: string): PartialDiffExplain {
  const cleaned = stripJsonFence(raw);
  if (!cleaned) return {};

  const obj = parseRootJsonObject(raw);
  if (!obj) {
    // 兼容本地 Codex 模式直接吐出纯文本 overview 的场景（跳过尚未开始的 ```json 围栏）
    const trimmed = cleaned.trim();
    if (trimmed && !trimmed.startsWith('{') && !trimmed.startsWith('`')) {
      return { overview: trimmed };
    }
    return {};
  }

  const plain = isPlainRecord(obj.plainSummary) ? obj.plainSummary : null;
  const result: PartialDiffExplain = {};

  const overview = nonEmptyString(obj.overview);
  if (overview) result.overview = overview;

  const headline = nonEmptyString(plain?.headline) ?? nonEmptyString(obj.headline);
  if (headline) result.headline = headline;

  const highlights = parseHighlightsList(plain?.highlights) ?? parseHighlightsList(obj.highlights);
  if (highlights) result.highlights = highlights;

  const attentionPoints = stringList(plain?.attentionPoints) ?? stringList(obj.attentionPoints);
  if (attentionPoints) result.attentionPoints = attentionPoints;

  const contractChanges = stringList(obj.contractChanges);
  if (contractChanges) result.contractChanges = contractChanges;

  const risks = stringList(obj.risks);
  if (risks) result.risks = risks;

  const files = parseFilesList(obj.files);
  if (files) result.files = files;

  return result;
}

export function hasPartialDiffExplainContent(partial: PartialDiffExplain | null | undefined): boolean {
  if (!partial) return false;
  return Boolean(
    partial.headline ||
      partial.overview ||
      (partial.highlights && partial.highlights.length > 0) ||
      (partial.attentionPoints && partial.attentionPoints.length > 0) ||
      (partial.contractChanges && partial.contractChanges.length > 0) ||
      (partial.risks && partial.risks.length > 0) ||
      (partial.files && partial.files.length > 0),
  );
}
