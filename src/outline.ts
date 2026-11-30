import { blankNonCode, bracketDelta } from "./constants";

export type OutlineKind =
  | "function"
  | "test"
  | "constant"
  | "validator"
  | "handler"
  | "struct"
  | "enum"
  | "alias"
  | "constructor"
  | "field";

export interface OutlinePosition {
  /** 0-indexed */
  line: number;
  /** 0-indexed */
  character: number;
}

export interface OutlineRange {
  start: OutlinePosition;
  /** exclusive */
  end: OutlinePosition;
}

export interface OutlineSymbol {
  name: string;
  /** what tells this symbol apart at a glance: a signature, a type... */
  detail: string;
  kind: OutlineKind;
  /** the whole declaration */
  range: OutlineRange;
  /** the name alone, always inside `range` */
  selectionRange: OutlineRange;
  children: OutlineSymbol[];
}

interface Name {
  name: string;
  start: number;
  end: number;
}

// Top-level declarations start at column 0, which is where `aiken fmt` puts
// them. Relying on that rather than on balanced brackets keeps the rest of the
// outline intact while a declaration is being typed. `use` is only a boundary.
const TOP_LEVEL_REGEX =
  /^(?:(?:pub|opaque)[ \t]+)*(fn|test|bench|validator|const|type|use)\b/gm;
// Names sit on the same line as their keyword, so that a keyword left alone
// does not take the next declaration's keyword for its name.
const VALUE_NAME_REGEX = /[ \t]+([a-z_]\w*)/y;
const TYPE_NAME_REGEX = /[ \t]+([A-Z]\w*)/y;
const HANDLER_REGEX = /(?:fn[ \t]+)?([a-z_]\w*)[ \t]*\(/y;
const CONSTRUCTOR_REGEX = /([A-Z]\w*)[ \t]*/y;
const TYPE_BODY_REGEX = /[^={]*([={])/y;

// Lists the declarations of a module: functions, tests, constants, validators
// with their handlers, and types with their constructors and fields.
export function extractOutline(text: string): OutlineSymbol[] {
  return new Outline(text).declarations();
}

class Outline {
  // The text with strings and comments blanked: same offsets, only code.
  private readonly code: string;
  private readonly lineStarts: number[] = [];

  constructor(text: string) {
    const lines = text.split("\n");
    this.code = lines.map(blankNonCode).join("\n");
    let offset = 0;
    for (const line of lines) {
      this.lineStarts.push(offset);
      offset += line.length + 1;
    }
  }

  declarations(): OutlineSymbol[] {
    const starts = [...this.code.matchAll(TOP_LEVEL_REGEX)];
    const symbols: OutlineSymbol[] = [];

    starts.forEach((match, i) => {
      const start = match.index!;
      const limit = starts[i + 1]?.index ?? this.code.length;
      // Comments are blank by now, so this also leaves out the documentation
      // of the next declaration.
      const end = start + this.code.slice(start, limit).trimEnd().length;
      const symbol = this.declaration(match[1], start, start + match[0].length, end);
      if (symbol) {
        symbols.push(symbol);
      }
    });

    return symbols;
  }

  private declaration(
    keyword: string,
    start: number,
    keywordEnd: number,
    end: number,
  ): OutlineSymbol | undefined {
    switch (keyword) {
      case "fn": {
        const name = this.nameAt(VALUE_NAME_REGEX, keywordEnd);
        return name && this.symbol("function", name, start, end, this.header(name.end, end));
      }
      case "test":
      case "bench": {
        const name = this.nameAt(VALUE_NAME_REGEX, keywordEnd);
        return name && this.symbol("test", name, start, end, keyword);
      }
      case "const": {
        const name = this.nameAt(VALUE_NAME_REGEX, keywordEnd);
        if (!name) {
          return undefined;
        }
        const annotation = /^\s*:([^=]*)=/.exec(this.code.slice(name.end, end));
        return this.symbol("constant", name, start, end, tidy(annotation?.[1] ?? ""));
      }
      case "validator":
        return this.validator(start, keywordEnd, end);
      case "type":
        return this.type(start, keywordEnd, end);
      default:
        return undefined;
    }
  }

  private validator(start: number, keywordEnd: number, end: number): OutlineSymbol {
    // Validators had no name before Aiken v1.1.0.
    const name = this.nameAt(VALUE_NAME_REGEX, keywordEnd) ?? {
      name: "validator",
      start: keywordEnd - "validator".length,
      end: keywordEnd,
    };
    const body = this.bodyOpen(name.end, end);
    return this.symbol(
      "validator",
      name,
      start,
      end,
      this.header(name.end, end),
      this.handlers(body + 1, end),
    );
  }

  private handlers(from: number, end: number): OutlineSymbol[] {
    const handlers: OutlineSymbol[] = [];
    let depth = 0;

    for (let i = from; i < end && depth >= 0; i++) {
      if (depth > 0 || !this.isWordStart(i)) {
        depth += bracketDelta(this.code[i]);
        continue;
      }
      const match = matchAt(HANDLER_REGEX, this.code, i);
      if (!match) {
        i = this.wordEnd(i) - 1;
        continue;
      }
      // Handlers were plain functions before Aiken v1.1.0: `fn spend(..)`.
      const nameStart = i + match[0].lastIndexOf(match[1]);
      const name = { name: match[1], start: nameStart, end: nameStart + match[1].length };
      const body = this.bodyOpen(name.end, end);
      const handlerEnd = (this.matchingClose(body, end) ?? end - 1) + 1;
      handlers.push(
        this.symbol("handler", name, i, handlerEnd, this.header(name.end, handlerEnd)),
      );
      i = handlerEnd - 1;
    }

    return handlers;
  }

  private type(start: number, keywordEnd: number, end: number): OutlineSymbol | undefined {
    const name = this.nameAt(TYPE_NAME_REGEX, keywordEnd);
    if (!name) {
      return undefined;
    }

    // Type parameters hold neither `=` nor `{`, so whichever comes first tells
    // an alias from a declaration.
    const marker = matchAt(TYPE_BODY_REGEX, this.code, name.end);
    if (!marker || TYPE_BODY_REGEX.lastIndex > end) {
      return this.symbol("struct", name, start, end, "");
    }
    const open = TYPE_BODY_REGEX.lastIndex - 1;
    if (marker[1] === "=") {
      return this.symbol("alias", name, start, end, tidy(this.code.slice(open + 1, end)));
    }

    const bodyEnd = this.matchingClose(open, end) ?? end;
    // `type Foo { a: Int }` is short for `type Foo { Foo { a: Int } }`.
    if (/^\s*[a-z_]/.test(this.code.slice(open + 1, bodyEnd))) {
      return this.symbol("struct", name, start, end, "", this.fields(open + 1, bodyEnd));
    }

    const constructors = this.constructors(open + 1, bodyEnd);
    if (constructors.length === 1 && constructors[0].name === name.name) {
      const [{ detail, children }] = constructors;
      return this.symbol("struct", name, start, end, detail, children);
    }
    const kind = constructors.length > 1 ? "enum" : "struct";
    return this.symbol(kind, name, start, end, "", constructors);
  }

  private constructors(from: number, end: number): OutlineSymbol[] {
    const constructors: OutlineSymbol[] = [];

    for (let i = from; i < end; i++) {
      if (!this.isWordStart(i)) {
        continue;
      }
      const match = matchAt(CONSTRUCTOR_REGEX, this.code, i);
      if (!match) {
        i = this.wordEnd(i) - 1;
        continue;
      }
      const name = { name: match[1], start: i, end: i + match[1].length };
      const open = CONSTRUCTOR_REGEX.lastIndex;
      const opener = open < end ? this.code[open] : "";

      // Positional arguments read well next to the name; labelled ones get a
      // line each.
      if (opener === "(" || opener === "{") {
        const close = this.matchingClose(open, end) ?? end - 1;
        const detail = opener === "(" ? tidy(this.code.slice(open, close + 1)) : "";
        constructors.push(
          this.symbol("constructor", name, i, close + 1, detail, this.fields(open + 1, close)),
        );
        i = close;
      } else {
        constructors.push(this.symbol("constructor", name, i, name.end, ""));
        i = name.end - 1;
      }
    }

    return constructors;
  }

  // The `label: Type` items of a comma-separated list.
  private fields(from: number, end: number): OutlineSymbol[] {
    const fields: OutlineSymbol[] = [];

    for (const [itemStart, itemEnd] of this.items(from, end)) {
      const item = this.code.slice(itemStart, itemEnd);
      const match = /^(\s*)([a-z_]\w*)\s*:/.exec(item);
      if (!match) {
        continue;
      }
      const start = itemStart + match[1].length;
      const name = { name: match[2], start, end: start + match[2].length };
      fields.push(
        this.symbol(
          "field",
          name,
          start,
          itemStart + item.trimEnd().length,
          tidy(item.slice(match[0].length)),
        ),
      );
    }

    return fields;
  }

  private items(from: number, end: number): Array<[number, number]> {
    const items: Array<[number, number]> = [];
    let depth = 0;
    let itemStart = from;

    for (let i = from; i < end; i++) {
      const char = this.code[i];
      if (char === "," && depth === 0) {
        items.push([itemStart, i]);
        itemStart = i + 1;
      } else if (char === "<") {
        depth++;
      } else if (char === ">" && this.code[i - 1] !== "-") {
        // `Pair<a, b>` nests its commas, the arrow of `fn(a) -> b` closes nothing.
        depth--;
      } else {
        depth += bracketDelta(char);
      }
    }
    items.push([itemStart, end]);

    return items;
  }

  // What stands between a name and its body: parameters and return type.
  private header(from: number, end: number): string {
    return tidy(this.code.slice(from, this.bodyOpen(from, end)));
  }

  // Offset of the `{` opening a body, or `end` when there is none yet.
  private bodyOpen(from: number, end: number): number {
    let depth = 0;
    for (let i = from; i < end; i++) {
      if (depth === 0 && this.code[i] === "{") {
        return i;
      }
      depth += bracketDelta(this.code[i]);
    }
    return end;
  }

  // Offset of the bracket closing the one at `open`, if it closes before `end`.
  private matchingClose(open: number, end: number): number | undefined {
    let depth = 0;
    for (let i = open; i < end; i++) {
      depth += bracketDelta(this.code[i]);
      if (depth === 0) {
        return i;
      }
    }
    return undefined;
  }

  private nameAt(regex: RegExp, offset: number): Name | undefined {
    const match = matchAt(regex, this.code, offset);
    return match
      ? { name: match[1], start: regex.lastIndex - match[1].length, end: regex.lastIndex }
      : undefined;
  }

  private isWordStart(offset: number): boolean {
    return isWordChar(this.code[offset]) && !isWordChar(this.code[offset - 1]);
  }

  private wordEnd(offset: number): number {
    let end = offset;
    while (isWordChar(this.code[end])) {
      end++;
    }
    return end;
  }

  private symbol(
    kind: OutlineKind,
    name: Name,
    start: number,
    end: number,
    detail: string,
    children: OutlineSymbol[] = [],
  ): OutlineSymbol {
    return {
      name: name.name,
      detail,
      kind,
      range: { start: this.position(start), end: this.position(end) },
      selectionRange: { start: this.position(name.start), end: this.position(name.end) },
      children,
    };
  }

  private position(offset: number): OutlinePosition {
    let low = 0;
    let high = this.lineStarts.length - 1;
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if (this.lineStarts[middle] <= offset) {
        low = middle;
      } else {
        high = middle - 1;
      }
    }
    return { line: low, character: offset - this.lineStarts[low] };
  }
}

function matchAt(regex: RegExp, code: string, offset: number): RegExpExecArray | null {
  regex.lastIndex = offset;
  return regex.exec(code);
}

// Puts a declaration fragment on a single line, undoing the layout `aiken fmt`
// gives to long lists: `(\n  a: Int,\n  b: Int,\n)` reads `(a: Int, b: Int)`.
function tidy(fragment: string): string {
  return fragment
    .replace(/\s+/g, " ")
    .replace(/([(<[]) /g, "$1")
    .replace(/,? ([)>\]])/g, "$1")
    .trim();
}

function isWordChar(char: string | undefined): boolean {
  return char !== undefined && /^\w$/.test(char);
}
