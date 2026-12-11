/**
 * JSON read as it arrives, of which only the values asked for are held, each from the byte it begins at to the byte it
 * ends at: an answer of any size costs the memory of the largest value asked for, never of the answer.
 */
import { NodeError } from "./http.js";

/** Where a value stands in the JSON text: each member's name from the root down, and `*` for an array's element. */
export type JsonPath = readonly string[];

const QUOTE = 0x22;
const BACKSLASH = 0x5c;
const COMMA = 0x2c;
const COLON = 0x3a;
const OPEN_ARRAY = 0x5b;
const CLOSE_ARRAY = 0x5d;
const OPEN_OBJECT = 0x7b;
const CLOSE_OBJECT = 0x7d;
/** The bytes of a member's name past which it is none a caller asks for, and is kept no further. */
const MAX_NAME = 256;

const isSpace = (b: number): boolean => b === 0x20 || b === 0x0a || b === 0x0d || b === 0x09;
const endsScalar = (b: number): boolean => b === COMMA || b === CLOSE_ARRAY || b === CLOSE_OBJECT || isSpace(b);

/**
 * Reads one JSON text part by part. `wanted` is asked of each value as it begins, by its path, and of none inside a
 * value it took; `give` is given each value it took, parsed, as soon as it ends. A text that is not JSON, or that ends
 * before its value does, is a `malformed` `NodeError`; a value not taken is read for its extent alone.
 */
export class JsonParts {
  readonly #wanted: (path: JsonPath) => boolean;
  readonly #give: (path: JsonPath, value: unknown) => void;
  /** The path of the value being read: the name or `*` of each object and array open around it. */
  readonly #path: string[] = [];
  /** The byte that closes each object and array open. */
  readonly #open: number[] = [];
  /** What the next byte that is no space begins: a value, the first of an array or its end, a name, the first of an object or its end, the colon after a name, or what follows a value. */
  #next: "value" | "first-value" | "name" | "first-name" | "colon" | "after" = "value";
  /** The token the last part ended inside, where it did. */
  #in: "string" | "name" | "scalar" | undefined;
  #escaped = false;
  #name: number[] = [];
  /** The bytes taken of the value asked for that is being read, and how many objects and arrays were open around it. */
  #taken: Uint8Array[] | undefined;
  #takenAt = 0;

  constructor(wanted: (path: JsonPath) => boolean, give: (path: JsonPath, value: unknown) => void) {
    this.#wanted = wanted;
    this.#give = give;
  }

  /** Reads the next part of the text. */
  push(part: Uint8Array): void {
    /** Where the bytes of this part taken begin. */
    let from = 0;
    const ended = (to: number): void => {
      this.#next = "after";
      if (this.#taken === undefined || this.#open.length !== this.#takenAt) return;
      this.#taken.push(part.slice(from, to));
      const bytes = this.#taken;
      this.#taken = undefined;
      this.#give([...this.#path], parsed(bytes));
    };
    for (let i = 0; i < part.length; i++) {
      const b = part[i]!;
      if (this.#in === "string" || this.#in === "name") {
        if (this.#escaped) this.#escaped = false;
        else if (b === BACKSLASH) this.#escaped = true;
        else if (b === QUOTE) {
          const name = this.#in === "name";
          this.#in = undefined;
          if (!name) ended(i + 1);
          else {
            this.#path[this.#path.length - 1] = nameOf(this.#name);
            this.#next = "colon";
          }
          continue;
        } else if (this.#in === "string") {
          // Most of an answer's bytes are inside its strings.
          while (i + 1 < part.length && part[i + 1] !== QUOTE && part[i + 1] !== BACKSLASH) i++;
        }
        if (this.#in === "name" && this.#name.length <= MAX_NAME) this.#name.push(b);
        continue;
      }
      if (this.#in === "scalar") {
        if (!endsScalar(b)) continue;
        this.#in = undefined;
        ended(i);
      }
      if (isSpace(b)) continue;
      const closes = this.#open.at(-1);
      switch (this.#next) {
        case "first-value":
        case "value":
          if (this.#next === "first-value" && b === CLOSE_ARRAY) {
            this.#close();
            ended(i + 1);
            break;
          }
          if (this.#taken === undefined && this.#wanted(this.#path)) {
            this.#taken = [];
            this.#takenAt = this.#open.length;
            from = i;
          }
          if (b === OPEN_OBJECT || b === OPEN_ARRAY) {
            this.#open.push(b === OPEN_OBJECT ? CLOSE_OBJECT : CLOSE_ARRAY);
            this.#path.push(b === OPEN_OBJECT ? "" : "*");
            this.#next = b === OPEN_OBJECT ? "first-name" : "first-value";
          } else if (b === COMMA || b === COLON || b === CLOSE_ARRAY || b === CLOSE_OBJECT) throw notJson();
          else this.#in = b === QUOTE ? "string" : "scalar";
          break;
        case "first-name":
        case "name":
          if (b === QUOTE) {
            this.#in = "name";
            this.#name = [];
          } else if (b === CLOSE_OBJECT && this.#next === "first-name") {
            this.#close();
            ended(i + 1);
          } else throw notJson();
          break;
        case "colon":
          if (b !== COLON) throw notJson();
          this.#next = "value";
          break;
        case "after":
          if (closes === undefined) throw notJson();
          if (b === COMMA) this.#next = closes === CLOSE_OBJECT ? "name" : "value";
          else if (b === closes) {
            this.#close();
            ended(i + 1);
          } else throw notJson();
      }
    }
    if (this.#taken !== undefined) this.#taken.push(part.slice(from));
  }

  /** Ends the text, which must have held one whole value. */
  end(): void {
    if (this.#open.length > 0 || this.#in === "string" || (this.#next !== "after" && this.#in !== "scalar")) throw notJson();
  }

  #close(): void {
    this.#open.pop();
    this.#path.pop();
  }
}

function notJson(): NodeError {
  return new NodeError("malformed", true, "the answer is not JSON");
}

function parsed(parts: readonly Uint8Array[]): unknown {
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(parts)));
  } catch (e) {
    throw new NodeError("malformed", true, "the answer is not JSON", { cause: e });
  }
}

/** A member's name from its bytes between the quotes; one longer than a caller asks for is the empty name. */
function nameOf(bytes: readonly number[]): string {
  if (bytes.length > MAX_NAME) return "";
  const name = parsed([Uint8Array.of(QUOTE, ...bytes, QUOTE)]);
  return typeof name === "string" ? name : "";
}
