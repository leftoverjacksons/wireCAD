/**
 * Formulas for the Expression node: arithmetic over named numbers.
 *
 * Parsed here rather than handed to `eval` or `Function`: a formula arrives in
 * a saved file, or from a model building by command, and must not be able to
 * do anything but arithmetic. The grammar is small on purpose.
 *
 *   sum     = product (('+' | '-') product)*
 *   product = unary (('*' | '/') unary)*
 *   unary   = '-' unary | '+' unary | power
 *   power   = atom ('^' unary)?           right-associative: 2^3^2 is 2^9,
 *                                         and -2^2 is -(2^2), as on paper
 *   atom    = number | name | name '(' sum (',' sum)* ')' | '(' sum ')'
 *
 * Angles are in degrees, as everywhere else in wireCAD.
 */

export type Expr =
  | { kind: 'number'; value: number }
  | { kind: 'name'; name: string }
  | { kind: 'unary'; op: '-'; arg: Expr }
  | { kind: 'binary'; op: '+' | '-' | '*' | '/' | '^'; left: Expr; right: Expr }
  | { kind: 'call'; fn: string; args: Expr[] };

/** A formula that could not be read, saying where. */
export class FormulaError extends Error {}

const DEGREES = Math.PI / 180;

const FUNCTIONS: Record<string, { arity: [number, number]; apply: (...args: number[]) => number }> = {
  min: { arity: [1, Infinity], apply: (...a) => Math.min(...a) },
  max: { arity: [1, Infinity], apply: (...a) => Math.max(...a) },
  abs: { arity: [1, 1], apply: Math.abs },
  sqrt: { arity: [1, 1], apply: Math.sqrt },
  round: { arity: [1, 1], apply: Math.round },
  floor: { arity: [1, 1], apply: Math.floor },
  ceil: { arity: [1, 1], apply: Math.ceil },
  sin: { arity: [1, 1], apply: (x) => Math.sin(x * DEGREES) },
  cos: { arity: [1, 1], apply: (x) => Math.cos(x * DEGREES) },
  tan: { arity: [1, 1], apply: (x) => Math.tan(x * DEGREES) },
  asin: { arity: [1, 1], apply: (x) => Math.asin(x) / DEGREES },
  acos: { arity: [1, 1], apply: (x) => Math.acos(x) / DEGREES },
  atan: { arity: [1, 1], apply: (x) => Math.atan(x) / DEGREES },
  atan2: { arity: [2, 2], apply: (y, x) => Math.atan2(y, x) / DEGREES },
};

const CONSTANTS: Record<string, number> = { pi: Math.PI };

/** Names a formula may not use for a value of its own. */
export function isReserved(name: string): boolean {
  return name in FUNCTIONS || name in CONSTANTS;
}

type Token =
  | { kind: 'number'; value: number; at: number }
  | { kind: 'name'; name: string; at: number }
  | { kind: 'op'; op: string; at: number }
  | { kind: 'end'; at: number };

function tokenize(text: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < text.length) {
    const c = text[i]!;
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    const number = /^(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?/.exec(text.slice(i));
    if (number !== null) {
      tokens.push({ kind: 'number', value: Number(number[0]), at: i });
      i += number[0].length;
      continue;
    }
    const name = /^[A-Za-z_][A-Za-z0-9_]*/.exec(text.slice(i));
    if (name !== null) {
      tokens.push({ kind: 'name', name: name[0], at: i });
      i += name[0].length;
      continue;
    }
    // A model or a keyboard may well type × and − for * and -.
    const op = c === '×' ? '*' : c === '−' ? '-' : c === '÷' ? '/' : c;
    if ('+-*/^(),'.includes(op)) {
      tokens.push({ kind: 'op', op, at: i });
      i++;
      continue;
    }
    throw new FormulaError(`"${c}" at ${i + 1} is not part of a formula`);
  }
  tokens.push({ kind: 'end', at: text.length });
  return tokens;
}

export function parseFormula(text: string): Expr {
  const tokens = tokenize(text);
  let at = 0;
  const peek = () => tokens[at]!;
  const isOp = (op: string) => {
    const token = peek();
    return token.kind === 'op' && token.op === op;
  };
  const where = (token: Token) => (token.kind === 'end' ? 'at the end' : `at ${token.at + 1}`);
  const expect = (op: string) => {
    if (!isOp(op)) throw new FormulaError(`Expected "${op}" ${where(peek())}`);
    at++;
  };

  function sum(): Expr {
    let left = product();
    while (isOp('+') || isOp('-')) {
      const op = (tokens[at++] as { op: '+' | '-' }).op;
      left = { kind: 'binary', op, left, right: product() };
    }
    return left;
  }
  function product(): Expr {
    let left = unary();
    while (isOp('*') || isOp('/')) {
      const op = (tokens[at++] as { op: '*' | '/' }).op;
      left = { kind: 'binary', op, left, right: unary() };
    }
    return left;
  }
  function power(): Expr {
    const base = atom();
    if (!isOp('^')) return base;
    at++;
    return { kind: 'binary', op: '^', left: base, right: unary() };
  }
  function unary(): Expr {
    if (isOp('-')) {
      at++;
      return { kind: 'unary', op: '-', arg: unary() };
    }
    if (isOp('+')) {
      at++;
      return unary();
    }
    return power();
  }
  function atom(): Expr {
    const token = peek();
    if (token.kind === 'number') {
      at++;
      return { kind: 'number', value: token.value };
    }
    if (token.kind === 'name') {
      at++;
      if (!isOp('(')) return { kind: 'name', name: token.name };
      const fn = FUNCTIONS[token.name];
      if (fn === undefined) throw new FormulaError(`There is no function "${token.name}"`);
      at++;
      const args = [sum()];
      while (isOp(',')) {
        at++;
        args.push(sum());
      }
      expect(')');
      const [least, most] = fn.arity;
      if (args.length < least || args.length > most) {
        const wanted = least === most ? `${least}` : most === Infinity ? `at least ${least}` : `${least} to ${most}`;
        throw new FormulaError(`${token.name} takes ${wanted} ${least === 1 && most === 1 ? 'value' : 'values'}`);
      }
      return { kind: 'call', fn: token.name, args };
    }
    if (isOp('(')) {
      at++;
      const inner = sum();
      expect(')');
      return inner;
    }
    throw new FormulaError(
      token.kind === 'end'
        ? 'The formula ends too soon'
        : `Unexpected "${token.kind === 'op' ? token.op : ''}" ${where(token)}`,
    );
  }

  if (peek().kind === 'end') throw new FormulaError('The formula is empty');
  const expr = sum();
  const rest = peek();
  if (rest.kind !== 'end')
    throw new FormulaError(`Unexpected ${rest.kind === 'op' ? `"${rest.op}"` : 'text'} ${where(rest)}`);
  return expr;
}

/** The names a formula reads, in the order they first appear; constants are not names. */
export function namesIn(expr: Expr): string[] {
  const seen: string[] = [];
  const walk = (e: Expr): void => {
    switch (e.kind) {
      case 'name':
        if (!(e.name in CONSTANTS) && !seen.includes(e.name)) seen.push(e.name);
        return;
      case 'unary':
        return walk(e.arg);
      case 'binary':
        walk(e.left);
        return walk(e.right);
      case 'call':
        return e.args.forEach(walk);
      case 'number':
        return;
    }
  };
  walk(expr);
  return seen;
}

/** The names of a formula as text, or none if it does not parse. */
export function formulaNames(text: string): string[] {
  try {
    return namesIn(parseFormula(text));
  } catch {
    return [];
  }
}

function binary(op: '+' | '-' | '*' | '/' | '^', a: number, b: number): number {
  switch (op) {
    case '+':
      return a + b;
    case '-':
      return a - b;
    case '*':
      return a * b;
    case '/':
      if (b === 0) throw new FormulaError('Division by zero');
      return a / b;
    case '^':
      return a ** b;
  }
}

export function evaluateFormula(expr: Expr, values: (name: string) => number | undefined): number {
  const value = (e: Expr): number => {
    switch (e.kind) {
      case 'number':
        return e.value;
      case 'name': {
        const constant = CONSTANTS[e.name];
        if (constant !== undefined) return constant;
        const given = values(e.name);
        if (given === undefined) throw new FormulaError(`Nothing is linked to "${e.name}"`);
        return given;
      }
      case 'unary':
        return -value(e.arg);
      case 'binary':
        return binary(e.op, value(e.left), value(e.right));
      case 'call':
        return FUNCTIONS[e.fn]!.apply(...e.args.map(value));
    }
  };
  const result = value(expr);
  if (!Number.isFinite(result)) throw new FormulaError('The result is not a finite number');
  return result;
}

/** A label as a formula writes it: *Lid clearance* is `lid_clearance`. */
export function identifierOf(label: string): string {
  const words = label
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (words === '') return '';
  return /^[0-9]/.test(words) ? `_${words}` : words;
}

/** The formula with every use of one name written as another; nothing else changes. */
export function renameInFormula(text: string, from: string, to: string): string {
  let tokens: Token[];
  try {
    tokens = tokenize(text);
  } catch {
    return text;
  }
  let out = '';
  let last = 0;
  for (const [index, token] of tokens.entries()) {
    if (token.kind !== 'name' || token.name !== from) continue;
    // A function of the same name is a call, not this value.
    const next = tokens[index + 1];
    if (next?.kind === 'op' && next.op === '(') continue;
    out += text.slice(last, token.at) + to;
    last = token.at + from.length;
  }
  return out + text.slice(last);
}
