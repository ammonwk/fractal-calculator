// Reads an equation from the LaTeX its input box produces into a syntax tree of
//   {type: 'number', value}, {type: 'variable', name},
//   {type: 'binary', operator, left, right} and {type: 'call', name, argument}.

/** Something wrong with an equation, worded for the person typing it. */
export class EquationError extends Error {}

// What commands stand for. All others are taken for functions.
const CONSTANTS = new Map([
    ['pi', Math.PI],
    ['e', Math.E],
    ['phi', 1.61803398875],
    ['gamma', 0.5772156649],
]);
const OPERATORS = new Map([
    ['cdot', '*'],
    ['times', '*'],
]);
const ALIASES = new Map([
    ['overline', 'conj'],
    ['bar', 'conj'],
    ['Re', 're'],
    ['Im', 'im'],
]);
const SPACES = new Set(['quad', 'qquad']);

const LEXEME = new RegExp(
    [
        /\s+|\\[ ,;:!]/, // spacing
        /\\(?<side>left|right)\s*(?<delimiter>\S)/,
        /\\(?<command>[a-zA-Z]+)/,
        /(?<number>[\d.]+)/,
        /(?<letter>[a-zA-Z])(?:_(?:\{(?<subscripts>[a-zA-Z\d]+)\}|(?<subscript>[a-zA-Z\d])))?/,
        /(?<other>[^])/,
    ]
        .map((part) => part.source)
        .join('|'),
    'g',
);

const number = (value) => ({ type: 'number', value });
const binary = (operator, left, right) => ({ type: 'binary', operator, left, right });
const call = (name, argument) => ({ type: 'call', name, argument });

/** Splits LaTeX into {symbol}, {command} and {leaf} tokens. A leaf is a finished piece of the tree. */
function read(latex) {
    const tokens = [];
    for (const { groups } of latex.matchAll(LEXEME)) {
        const { side, delimiter, command, number: digits, letter, subscripts, subscript, other } = groups;
        if (delimiter) {
            if (!'()|'.includes(delimiter)) throw new EquationError(`“${delimiter}” can’t be used as a bracket.`);
            tokens.push({ symbol: delimiter === '|' ? `${side}|` : delimiter });
        } else if (command) {
            if (OPERATORS.has(command)) tokens.push({ symbol: OPERATORS.get(command) });
            else if (CONSTANTS.has(command)) tokens.push({ leaf: number(CONSTANTS.get(command)) });
            else if (!SPACES.has(command)) tokens.push({ command: ALIASES.get(command) ?? command });
        } else if (digits) {
            const value = Number(digits);
            if (Number.isNaN(value)) throw new EquationError(`“${digits}” isn’t a number.`);
            tokens.push({ leaf: number(value) });
        } else if (letter) {
            const index = subscripts || subscript;
            if (letter === 'e' && !index) tokens.push({ leaf: number(Math.E) });
            else tokens.push({ leaf: { type: 'variable', name: index ? `${letter}_${index}` : letter } });
        } else if (other === '=') {
            throw new EquationError('This is what z becomes next, so it needs no “=”.');
        } else if (other) {
            if (!'+-*/^(){}'.includes(other)) throw new EquationError(`“${other}” means nothing here.`);
            tokens.push({ symbol: other });
        }
    }
    return tokens;
}

const CLOSING = { '(': ')', '{': '}', 'left|': 'right|' };
const spelled = ({ symbol, command, leaf }) =>
    symbol?.replace(/left|right/, '') || command || (leaf.name ?? leaf.value);

/** Throws an EquationError if it can't make sense of the whole thing. */
export function parse(latex) {
    const tokens = read(latex);
    let at = 0;
    const next = (...symbols) => symbols.includes(tokens[at]?.symbol);
    const take = (symbol) => next(symbol) && !!++at;

    function sum() {
        let node = product();
        while (next('+', '-')) node = binary(tokens[at++].symbol, node, product());
        return node;
    }

    function product() {
        let node = power();
        for (;;) {
            if (next('*', '/')) {
                node = binary(tokens[at++].symbol, node, power());
            }
            // side by side is multiplied too
            else if (tokens[at]?.leaf || tokens[at]?.command || next(...Object.keys(CLOSING))) {
                node = binary('*', node, power());
            } else {
                return node;
            }
        }
    }

    function power() {
        if (take('-')) return binary('*', number(-1), power());
        let node = atom();
        while (take('^')) node = binary('^', node, take('-') ? binary('*', number(-1), atom()) : atom());
        return node;
    }

    function atom() {
        const token = tokens[at++];
        if (!token) {
            throw new EquationError(
                at > 1 ? `Something is missing after “${spelled(tokens[at - 2])}”.` : 'Type an equation, like z² + c.',
            );
        }
        if (token.leaf) return token.leaf;
        if (token.command === 'frac') return binary('/', atom(), atom());
        // (sin(x)^2 is taken for sin(x^2). Not what a textbook would say, but saved pictures depend on it.)
        if (token.command) return call(token.command, power());
        const closing = CLOSING[token.symbol];
        if (!closing) throw new EquationError(`Something is missing before “${spelled(token)}”.`);
        if (next(closing)) throw new EquationError('There’s an empty spot to fill in.');
        const inside = sum();
        if (!take(closing)) throw new EquationError(`A “${spelled(token)}” is never closed.`);
        return token.symbol === 'left|' ? call('abs', inside) : inside;
    }

    const tree = sum();
    if (at < tokens.length) throw new EquationError(`“${spelled(tokens[at])}” doesn’t belong there.`);
    return tree;
}
