// turtle-shell: Spotlight's calculator. evaluate(query) answers math
// ("1+3", "sqrt(2", "15% of 80", "2^10", "5!") and unit conversions
// ("300F to C", "5 kg in lb", "2 h to min"; a bare "5 km" converts to its
// usual partner, here miles), or returns null when the query isn't one.
//
// It is a small hand-written parser (no eval()) that runs synchronously on
// every keystroke, like the rest of Spotlight's search (spotlight.js): no
// network, so no currencies.
//
// Only real calculations answer: a lone number ("2048"), constant ("e",
// "pi") or unknown word gives null, so app searches aren't taken over.
// Missing closing brackets are added ("sqrt(2" is sqrt(2)), so the answer
// shows while typing.
//
// Angles are in degrees; ending the query with "in rad" (or "in tau",
// "in turns", "in deg") reads that calculation's angles in that unit:
// "sin(90) in rad" is the sine of 90 radians.
//
// The answer: {text (shown, in the locale's format), copy (plain, for the
// clipboard), expression (how the query was read, shown muted), equation
// (expression = answer, for Copy Equation), input (the math, for GNOME
// Calculator's --equation; null for conversions), conversion (true for
// units)}.
//
// Pure JS without GI imports, so it also runs under plain gjs.

const MATH_DIGITS = 10; // significant digits of an answer
const CONVERT_DIGITS = 6; // of a conversion
const SCIENTIFIC_ABOVE = 1e15;
const SCIENTIFIC_BELOW = 1e-9;
const SNAP = 1e-12; // trig results this close to 0 are 0 (sin(180))

// --- angles ----------------------------------------------------------------

const ANGLES = {
    deg: {factor: Math.PI / 180, name: 'degrees', symbol: '°'},
    rad: {factor: 1, name: 'radians', symbol: ' rad'},
    turn: {factor: 2 * Math.PI, name: 'turns', symbol: ' turns'},
};

const ANGLE_WORDS = {
    deg: 'deg', degs: 'deg', degree: 'deg', degrees: 'deg', '°': 'deg',
    rad: 'rad', rads: 'rad', radian: 'rad', radians: 'rad',
    tau: 'turn', turn: 'turn', turns: 'turn',
};

// "… in rad": the angle unit for that calculation.
const ANGLE_SUFFIX = /^(.*\S)\s+(?:in|to|as)\s+(\S+)\s*$/i;

// --- units -------------------------------------------------------------------

// Each unit: [symbol, size in the category's base unit, aliases...]
// (aliases are matched case-insensitively, with spaces squeezed).
const UNITS = {
    length: [ // metres
        ['mm', 1e-3, 'millimeter', 'millimeters', 'millimetre', 'millimetres'],
        ['cm', 1e-2, 'centimeter', 'centimeters', 'centimetre', 'centimetres'],
        ['m', 1, 'meter', 'meters', 'metre', 'metres'],
        ['km', 1e3, 'kilometer', 'kilometers', 'kilometre', 'kilometres'],
        ['µm', 1e-6, 'um', 'μm', 'micrometer', 'micrometers', 'micron', 'microns'],
        ['in', 0.0254, 'inch', 'inches', '"'],
        ['ft', 0.3048, 'foot', 'feet', '\''],
        ['yd', 0.9144, 'yard', 'yards'],
        ['mi', 1609.344, 'mile', 'miles'],
        ['nmi', 1852, 'nautical mile', 'nautical miles'],
    ],
    mass: [ // grams
        ['mg', 1e-3, 'milligram', 'milligrams'],
        ['g', 1, 'gram', 'grams', 'gr'],
        ['kg', 1e3, 'kilogram', 'kilograms', 'kilo', 'kilos'],
        ['t', 1e6, 'tonne', 'tonnes', 'metric ton', 'metric tons'],
        ['oz', 28.349523125, 'ounce', 'ounces'],
        ['lb', 453.59237, 'lbs', 'pound', 'pounds'],
        ['st', 6350.29318, 'stone', 'stones'],
    ],
    temperature: [], // affine: TEMPERATURES below
    volume: [ // millilitres (US customary measures)
        ['ml', 1, 'milliliter', 'milliliters', 'millilitre', 'millilitres'],
        ['cl', 10, 'centiliter', 'centiliters', 'centilitre', 'centilitres'],
        ['dl', 100, 'deciliter', 'deciliters', 'decilitre', 'decilitres'],
        ['l', 1000, 'liter', 'liters', 'litre', 'litres'],
        ['m³', 1e6, 'm3', 'cubic meter', 'cubic meters', 'cubic metre', 'cubic metres'],
        ['tsp', 4.92892159375, 'teaspoon', 'teaspoons'],
        ['tbsp', 14.78676478125, 'tablespoon', 'tablespoons'],
        ['fl oz', 29.5735295625, 'floz', 'fluid ounce', 'fluid ounces'],
        ['cup', 236.5882365, 'cups'],
        ['pt', 473.176473, 'pint', 'pints'],
        ['qt', 946.352946, 'quart', 'quarts'],
        ['gal', 3785.411784, 'gallon', 'gallons'],
    ],
    area: [ // square metres
        ['cm²', 1e-4, 'cm2', 'sq cm', 'square centimeter', 'square centimeters'],
        ['m²', 1, 'm2', 'sq m', 'sqm', 'square meter', 'square meters', 'square metre', 'square metres'],
        ['km²', 1e6, 'km2', 'sq km', 'square kilometer', 'square kilometers'],
        ['ha', 1e4, 'hectare', 'hectares'],
        ['in²', 0.00064516, 'in2', 'sq in', 'square inch', 'square inches'],
        ['ft²', 0.09290304, 'ft2', 'sq ft', 'sqft', 'square foot', 'square feet'],
        ['yd²', 0.83612736, 'yd2', 'sq yd', 'square yard', 'square yards'],
        ['mi²', 2589988.110336, 'mi2', 'sq mi', 'square mile', 'square miles'],
        ['ac', 4046.8564224, 'acre', 'acres'],
    ],
    speed: [ // metres per second
        ['m/s', 1, 'mps'],
        ['km/h', 1 / 3.6, 'kph', 'kmh', 'kmph', 'km/hr'],
        ['mph', 0.44704, 'mi/h', 'mi/hr'],
        ['ft/s', 0.3048, 'fps'],
        ['kn', 1852 / 3600, 'knot', 'knots', 'kt', 'kts'],
    ],
    time: [ // seconds
        ['ms', 1e-3, 'millisecond', 'milliseconds', 'msec'],
        ['s', 1, 'sec', 'secs', 'second', 'seconds'],
        ['min', 60, 'mins', 'minute', 'minutes'],
        ['h', 3600, 'hr', 'hrs', 'hour', 'hours'],
        ['d', 86400, 'day', 'days'],
        ['wk', 604800, 'wks', 'week', 'weeks'],
        ['yr', 31557600, 'yrs', 'year', 'years'], // (Julian: 365.25 days)
    ],
    data: [ // bytes
        ['bit', 1 / 8, 'bits'],
        ['B', 1, 'b', 'byte', 'bytes'],
        ['kB', 1e3, 'kb', 'kilobyte', 'kilobytes'],
        ['MB', 1e6, 'mb', 'megabyte', 'megabytes'],
        ['GB', 1e9, 'gb', 'gigabyte', 'gigabytes'],
        ['TB', 1e12, 'tb', 'terabyte', 'terabytes'],
        ['PB', 1e15, 'pb', 'petabyte', 'petabytes'],
        ['KiB', 1024, 'kibibyte', 'kibibytes'],
        ['MiB', 1024 ** 2, 'mebibyte', 'mebibytes'],
        ['GiB', 1024 ** 3, 'gibibyte', 'gibibytes'],
        ['TiB', 1024 ** 4, 'tebibyte', 'tebibytes'],
        ['kbit', 1e3 / 8, 'kilobit', 'kilobits'],
        ['Mbit', 1e6 / 8, 'megabit', 'megabits'],
        ['Gbit', 1e9 / 8, 'gigabit', 'gigabits'],
    ],
    angle: [ // radians
        ['°', Math.PI / 180, 'deg', 'degs', 'degree', 'degrees'],
        ['rad', 1, 'rads', 'radian', 'radians'],
        ['turn', 2 * Math.PI, 'turns', 'tau', 'rev', 'revs', 'revolution', 'revolutions'],
    ],
};

// Temperatures: [symbol, to kelvin, from kelvin, aliases...].
const TEMPERATURES = [
    ['°C', c => c + 273.15, k => k - 273.15, 'c', 'celsius', 'degc', 'deg c', 'degrees c', 'degrees celsius', 'centigrade'],
    ['°F', f => (f - 32) * 5 / 9 + 273.15, k => (k - 273.15) * 9 / 5 + 32,
        'f', 'fahrenheit', 'degf', 'deg f', 'degrees f', 'degrees fahrenheit'],
    ['K', k => k, k => k, 'k', 'kelvin', 'kelvins'],
];

// A bare value ("5 km") converts to these.
const PARTNERS = {
    mm: 'in', cm: 'in', m: 'ft', km: 'mi', in: 'cm', ft: 'm', yd: 'm', mi: 'km', nmi: 'km',
    g: 'oz', kg: 'lb', oz: 'g', lb: 'kg', st: 'kg',
    '°C': '°F', '°F': '°C', K: '°C',
    ml: 'fl oz', l: 'gal', 'fl oz': 'ml', cup: 'ml', tsp: 'ml', tbsp: 'ml', pt: 'l', qt: 'l', gal: 'l',
    'm²': 'ft²', 'ft²': 'm²', 'km²': 'mi²', 'mi²': 'km²', ha: 'ac', ac: 'ha',
    'km/h': 'mph', mph: 'km/h', 'm/s': 'km/h', kn: 'km/h',
    '°': 'rad', rad: '°',
};

// alias (lower case) -> {symbol, category, size | toK, fromK}
const UNIT_INDEX = new Map();
for (const [category, units] of Object.entries(UNITS)) {
    for (const [symbol, size, ...aliases] of units) {
        const unit = {symbol, category, size};
        for (const alias of [symbol, ...aliases])
            UNIT_INDEX.set(alias.toLowerCase(), unit);
    }
}
for (const [symbol, toK, fromK, ...aliases] of TEMPERATURES) {
    const unit = {symbol, category: 'temperature', toK, fromK};
    for (const alias of [symbol, ...aliases])
        UNIT_INDEX.set(alias.toLowerCase(), unit);
}
const UNITS_BY_SYMBOL = new Map([...UNIT_INDEX.values()].map(u => [u.symbol, u]));

function lookupUnit(text) {
    return UNIT_INDEX.get(text.trim().replace(/\s+/g, ' ').toLowerCase()) ?? null;
}

// "300 °F → °C": its own spacing for each unit.
const withUnit = (number, unit) => unit.symbol === '°'
    ? `${number}°` : `${number} ${unit.symbol}`;

// --- tokens -----------------------------------------------------------------

const CONSTANTS = {
    __proto__: null, // (looked up with "in")
    pi: {value: Math.PI, print: 'π'},
    'π': {value: Math.PI, print: 'π'},
    tau: {value: 2 * Math.PI, print: 'τ'},
    'τ': {value: 2 * Math.PI, print: 'τ'},
    e: {value: Math.E, print: 'e'},
};

// Trigonometric functions take (or, inverse, give) angles.
const FUNCTIONS = {
    __proto__: null,
    sqrt: {f: Math.sqrt, print: '√'},
    cbrt: {f: Math.cbrt},
    sin: {trig: 'sin'},
    cos: {trig: 'cos'},
    tan: {trig: 'tan'},
    asin: {inverse: Math.asin},
    acos: {inverse: Math.acos},
    atan: {inverse: Math.atan},
    arcsin: {inverse: Math.asin, print: 'asin'},
    arccos: {inverse: Math.acos, print: 'acos'},
    arctan: {inverse: Math.atan, print: 'atan'},
    sinh: {f: Math.sinh},
    cosh: {f: Math.cosh},
    tanh: {f: Math.tanh},
    ln: {f: Math.log},
    log: {f: Math.log10},
    log10: {f: Math.log10},
    log2: {f: Math.log2},
    exp: {f: Math.exp},
    abs: {f: Math.abs},
    round: {f: Math.round},
    floor: {f: Math.floor},
    ceil: {f: Math.ceil},
};

const OPERATORS = {
    '+': '+', '-': '-', '−': '-', '–': '-',
    '*': '*', '×': '*', '·': '*', '⋅': '*',
    '/': '/', '÷': '/', '∕': '/',
    '^': '^', '%': '%', '!': '!', '(': '(', ')': ')', '√': '√',
};

function tokenize(text) {
    const tokens = [];
    let i = 0;
    while (i < text.length) {
        const rest = text.slice(i);
        let m;
        if ((m = /^\s+/.exec(rest))) {
            i += m[0].length;
        } else if ((m = /^(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?/i.exec(rest))) {
            tokens.push({type: 'num', value: Number(m[0]), text: m[0]});
            i += m[0].length;
        } else if (rest.startsWith('**')) {
            tokens.push({type: 'op', op: '^'});
            i += 2;
        } else if (/^x(?![a-z])/i.test(rest)) {
            // (x multiplies: "3x4", "3 x 4")
            tokens.push({type: 'op', op: '*'});
            i += 1;
        } else if ((m = /^[a-zπτ][a-z0-9]*/i.exec(rest))) {
            tokens.push({type: 'word', word: m[0].toLowerCase()});
            i += m[0].length;
        } else if (OPERATORS[rest[0]]) {
            tokens.push({type: 'op', op: OPERATORS[rest[0]]});
            i += 1;
        } else {
            return null;
        }
    }
    return tokens;
}

// --- parsing ---------------------------------------------------------------
//
// expression := term (('+' | '-') term)*      ("80 + 15%" is 80 × 1.15)
// term       := unary (('*' | '/' | implicit) unary | 'of' unary)*
// unary      := ('-' | '+') unary | power
// power      := postfix ('^' unary)?
// postfix    := primary ('!' | '%')*
// primary    := number | constant | '(' expression ')'? | function argument
//             | '√' postfix
// Nodes: {type: 'num' | 'const' | 'neg' | 'bin' | 'call' | 'pct' | 'fact', ...}

class Parser {
    constructor(tokens) {
        this.tokens = tokens;
        this.pos = 0;
        this.trig = false; // (any trigonometry: the angle unit matters)
    }

    peek() {
        return this.tokens[this.pos] ?? null;
    }

    isOp(op) {
        const t = this.peek();
        return t?.type === 'op' && t.op === op;
    }

    next() {
        return this.tokens[this.pos++] ?? null;
    }

    parse() {
        if (this.tokens.length === 0)
            return null;
        const node = this.expression();
        return this.pos === this.tokens.length ? node : null;
    }

    expression() {
        let left = this.term();
        while (this.isOp('+') || this.isOp('-')) {
            const op = this.next().op;
            const right = this.term();
            left = {type: 'bin', op, left, right};
        }
        return left;
    }

    // Can the token start an implicit multiplication ("2pi", "3(4+1)")?
    startsFactor(t) {
        if (!t)
            return false;
        if (t.type === 'num')
            return true;
        if (t.type === 'op')
            return t.op === '(' || t.op === '√';
        return t.word in CONSTANTS || t.word in FUNCTIONS;
    }

    term() {
        let left = this.unary();
        for (;;) {
            const t = this.peek();
            if (this.isOp('*') || this.isOp('/')) {
                const op = this.next().op;
                left = {type: 'bin', op, left, right: this.unary()};
            } else if (t?.type === 'word' && t.word === 'of' && left.type === 'pct') {
                this.next();
                left = {type: 'bin', op: 'of', left, right: this.unary()};
            } else if (this.startsFactor(t) && !(t.type === 'num' && left.type === 'num')) {
                left = {type: 'bin', op: '*', implicit: true, left, right: this.power()};
            } else {
                return left;
            }
        }
    }

    unary() {
        if (this.isOp('-')) {
            this.next();
            return {type: 'neg', child: this.unary()};
        }
        if (this.isOp('+')) {
            this.next();
            return this.unary();
        }
        return this.power();
    }

    power() {
        const base = this.postfix();
        if (this.isOp('^')) {
            this.next();
            return {type: 'bin', op: '^', left: base, right: this.unary()};
        }
        return base;
    }

    postfix() {
        let node = this.primary();
        for (;;) {
            if (this.isOp('!')) {
                this.next();
                node = {type: 'fact', child: node};
            } else if (this.isOp('%')) {
                this.next();
                node = {type: 'pct', child: node};
            } else {
                return node;
            }
        }
    }

    primary() {
        const t = this.next();
        if (!t)
            throw new Error('unexpected end');
        if (t.type === 'num')
            return {type: 'num', value: t.value, text: t.text};
        if (t.type === 'op' && t.op === '(') {
            const child = this.expression();
            // (a missing ")" at the end is added)
            if (this.isOp(')'))
                this.next();
            else if (this.peek())
                throw new Error('expected )');
            return {type: 'paren', child};
        }
        if (t.type === 'op' && t.op === '√') {
            return {type: 'call', name: 'sqrt', fn: FUNCTIONS.sqrt, arg: this.postfix()};
        }
        if (t.type === 'word' && t.word in CONSTANTS)
            return {type: 'const', ...CONSTANTS[t.word]};
        if (t.type === 'word' && t.word in FUNCTIONS) {
            const fn = FUNCTIONS[t.word];
            if (fn.trig || fn.inverse)
                this.trig = true;
            // "sin(30)^2" squares the sine; "sqrt 16" works without brackets.
            const arg = this.isOp('(') ? this.primary() : this.power();
            const name = fn === FUNCTIONS.sqrt ? 'sqrt' : fn.print ?? t.word;
            return {type: 'call', name, fn, arg};
        }
        throw new Error(`unexpected ${t.word ?? t.op}`);
    }
}

function factorial(n) {
    if (!Number.isInteger(n) || n < 0 || n > 170)
        return NaN;
    let r = 1;
    for (let i = 2; i <= n; i++)
        r *= i;
    return r;
}

const snap = v => Math.abs(v) < SNAP ? 0 : v;

function trig(name, x) {
    const s = snap(Math.sin(x));
    const c = snap(Math.cos(x));
    if (name === 'sin')
        return s;
    if (name === 'cos')
        return c;
    return c === 0 ? NaN : s / c;
}

function evalNode(node, angle) {
    switch (node.type) {
    case 'num':
    case 'const':
        return node.value;
    case 'paren':
        return evalNode(node.child, angle);
    case 'neg':
        return -evalNode(node.child, angle);
    case 'pct':
        return evalNode(node.child, angle) / 100;
    case 'fact':
        return factorial(evalNode(node.child, angle));
    case 'call': {
        const x = evalNode(node.arg, angle);
        if (node.fn.trig)
            return trig(node.fn.trig, x * angle.factor);
        if (node.fn.inverse)
            return node.fn.inverse(x) / angle.factor;
        return node.fn.f(x);
    }
    case 'bin': {
        const a = evalNode(node.left, angle);
        const b = evalNode(node.right, angle);
        switch (node.op) {
        case '+':
        case '-': {
            // "80 + 15%": 15% of 80 more.
            const delta = node.right.type === 'pct' ? a * b : b;
            const result = node.op === '+' ? a + delta : a - delta;
            // 0.1 + 0.2 - 0.3 is 0, not what rounding left.
            return Math.abs(result) < Math.max(Math.abs(a), Math.abs(delta)) * 1e-15
                ? 0 : result;
        }
        case '*':
        case 'of':
            return a * b;
        case '/':
            return b === 0 ? NaN : a / b;
        case '^':
            return a ** b;
        }
    }
    }
    return NaN;
}

const PRINT_OPS = {'+': '+', '-': '−', '*': '×', '/': '÷', 'of': 'of'};

function printNode(node) {
    switch (node.type) {
    case 'num':
        return node.text;
    case 'const':
        return node.print;
    case 'paren':
        return `(${printNode(node.child)})`;
    case 'neg':
        return `−${printNode(node.child)}`;
    case 'pct':
        return `${printNode(node.child)}%`;
    case 'fact':
        return `${printNode(node.child)}!`;
    case 'call': {
        const arg = printNode(node.arg);
        const wrapped = node.arg.type === 'paren' ? arg : `(${arg})`;
        return node.name === 'sqrt' ? `√${wrapped}` : `${node.name}${wrapped}`;
    }
    case 'bin':
        if (node.op === '^')
            return `${printNode(node.left)}^${printNode(node.right)}`;
        // "2π", "3(4 + 1)"; else "2 × x"
        if (node.implicit && node.left.type === 'num' && node.right.type !== 'num')
            return `${printNode(node.left)}${printNode(node.right)}`;
        return `${printNode(node.left)} ${PRINT_OPS[node.op]} ${printNode(node.right)}`;
    }
    return '?';
}

// Is the query just a value ("2048", "-5", "pi"), not a calculation?
function isBare(node) {
    if (node.type === 'num' || node.type === 'const')
        return true;
    if (node.type === 'neg' || node.type === 'paren' || node.type === 'pct')
        return isBare(node.child);
    return false;
}

function parseMath(text) {
    const tokens = tokenize(text);
    if (!tokens)
        return null;
    const parser = new Parser(tokens);
    try {
        const node = parser.parse();
        return node ? {node, trig: parser.trig} : null;
    } catch {
        return null;
    }
}

// --- numbers ------------------------------------------------------------------

let _formatters = null;

function formatters() {
    if (!_formatters) {
        const make = options => {
            try {
                return new Intl.NumberFormat(undefined, options);
            } catch {
                return new Intl.NumberFormat('en-US', options);
            }
        };
        _formatters = {
            [MATH_DIGITS]: make({maximumSignificantDigits: MATH_DIGITS}),
            [CONVERT_DIGITS]: make({maximumSignificantDigits: CONVERT_DIGITS}),
            integer: make({maximumFractionDigits: 0}),
        };
    }
    return _formatters;
}

const SUPERSCRIPTS = {'-': '⁻', 0: '⁰', 1: '¹', 2: '²', 3: '³', 4: '⁴', 5: '⁵', 6: '⁶', 7: '⁷', 8: '⁸', 9: '⁹'};

// {text, copy}: rounded to `digits` significant digits (whole numbers
// up to 10^15 keep all theirs), very big or small ones as 1.5 × 10¹⁸.
export function formatNumber(value, digits = MATH_DIGITS) {
    if (!Number.isFinite(value))
        return null;
    if (value === 0)
        return {text: '0', copy: '0'};
    const abs = Math.abs(value);
    if (abs >= SCIENTIFIC_ABOVE || abs < SCIENTIFIC_BELOW) {
        const [mantissa, exponent] = value.toExponential(digits - 1).split('e');
        const trimmed = mantissa.includes('.')
            ? mantissa.replace(/0+$/, '').replace(/\.$/, '') : mantissa;
        const exp = String(Number(exponent));
        const sup = [...exp].map(c => SUPERSCRIPTS[c]).join('');
        const shown = formatters()[MATH_DIGITS].format(Number(trimmed));
        return {text: `${shown.replace(/^-/, '−')} × 10${sup}`, copy: `${trimmed}e${exp}`};
    }
    const whole = abs >= 10 ** digits;
    const rounded = whole ? Math.round(value) : Number(value.toPrecision(digits));
    const formatter = whole ? formatters().integer : formatters()[digits];
    return {
        text: formatter.format(rounded).replace(/^-/, '−'),
        copy: String(rounded),
    };
}

// --- answers ------------------------------------------------------------------

function answerMath(text, angleKey) {
    const parsed = parseMath(text);
    if (!parsed || isBare(parsed.node))
        return null;
    // ("… in rad" needs trigonometry to change)
    if (angleKey && !parsed.trig)
        return null;
    const angle = ANGLES[angleKey ?? 'deg'];
    const value = evalNode(parsed.node, angle);
    const number = formatNumber(value);
    if (!number)
        return null;
    const topInverse = parsed.node.type === 'call' && parsed.node.fn.inverse;
    const symbol = topInverse ? angle.symbol : '';
    let expression = printNode(parsed.node);
    if (parsed.trig)
        expression += ` · ${angle.name}`;
    return {
        text: `${number.text}${symbol}`,
        copy: number.copy,
        expression,
        equation: `${printNode(parsed.node)} = ${number.text}${symbol}`,
        input: angleKey ? null : printNode(parsed.node),
        conversion: false,
    };
}

// "<number expression> <unit>" -> {value, printed, unit}, the longest unit
// that leaves a number before it.
function splitQuantity(text) {
    for (let i = 1; i < text.length; i++) {
        const unit = lookupUnit(text.slice(i));
        if (!unit)
            continue;
        const parsed = parseMath(text.slice(0, i));
        if (!parsed || parsed.trig)
            continue;
        const value = evalNode(parsed.node, ANGLES.deg);
        if (!Number.isFinite(value))
            continue;
        // ("(2 + 3) m": the unit is for the whole of it)
        const printed = printNode(parsed.node);
        return {value, printed: parsed.node.type === 'bin' ? `(${printed})` : printed, unit};
    }
    return null;
}

function convert(value, from, to) {
    if (from.category === 'temperature')
        return to.fromK(from.toK(value));
    return value * from.size / to.size;
}

function answerConversion(text) {
    // "300F to C", "2 in in cm" (the last connector splits), "5 km"
    // ("7 days to die" isn't one: what follows "to" must be a unit)
    const m = /^(.*\S)\s*(?:\s(?:to|in|as|into)\s|->|→|=>)\s*(.+)$/i.exec(text);
    let target = m ? lookupUnit(m[2]) : null;
    if (m && !target)
        return null;
    const quantity = splitQuantity(m ? m[1] : text);
    if (!quantity)
        return null;
    const unit = quantity.unit;
    target ??= UNITS_BY_SYMBOL.get(PARTNERS[unit.symbol]);
    if (!target)
        return null;
    if (target.category !== unit.category || target === unit)
        return null;
    const value = convert(quantity.value, unit, target);
    const number = formatNumber(value, CONVERT_DIGITS);
    if (!number)
        return null;
    const answer = withUnit(number.text, target);
    return {
        text: answer,
        copy: number.copy,
        expression: `${withUnit(quantity.printed, unit)} → ${target.symbol}`,
        equation: `${withUnit(quantity.printed, unit)} = ${answer}`,
        input: null,
        conversion: true,
    };
}

export function evaluate(query) {
    const text = query.trim();
    if (!text || text.length > 200 || !/[\dπτ]|pi|tau|\be\b/i.test(text))
        return null;
    try {
        // "sin(90) in rad": the angle unit for this calculation.
        const suffix = ANGLE_SUFFIX.exec(text);
        const angleKey = suffix ? ANGLE_WORDS[suffix[2].toLowerCase()] : null;
        if (angleKey) {
            const answer = answerMath(suffix[1], angleKey);
            if (answer)
                return answer;
        }
        return answerMath(text, null) ?? answerConversion(text);
    } catch (e) {
        console.warn(`turtle-spotlight: calculator: ${e.message}`);
        return null;
    }
}
