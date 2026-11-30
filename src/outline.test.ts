import * as assert from "assert";
import { OutlineSymbol, extractOutline } from "./outline";

// `kind name detail`, children indented under their parent.
function render(symbols: OutlineSymbol[], indent = ""): string[] {
  return symbols.flatMap((symbol) => [
    `${indent}${symbol.kind} ${symbol.name} ${symbol.detail}`.trimEnd(),
    ...render(symbol.children, indent + "  "),
  ]);
}

function outline(lines: string[]): string[] {
  return render(extractOutline(lines.join("\n")));
}

function find(symbols: OutlineSymbol[], name: string): OutlineSymbol {
  for (const symbol of symbols) {
    if (symbol.name === name) {
      return symbol;
    }
    try {
      return find(symbol.children, name);
    } catch {
      // not under this one
    }
  }
  throw new Error(`no symbol named ${name}`);
}

function span(symbol: OutlineSymbol): [number, number, number, number] {
  const { start, end } = symbol.range;
  return [start.line, start.character, end.line, end.character];
}

describe("extractOutline", () => {
  it("lists functions with their signature", () => {
    assert.deepStrictEqual(
      outline([
        "use aiken/collection/list",
        "",
        "pub fn add(a: Int, b: Int) -> Int {",
        "  a + b",
        "}",
        "",
        "fn noop() {",
        "  let nested = fn(x) { x }",
        "  Void",
        "}",
      ]),
      ["function add (a: Int, b: Int) -> Int", "function noop ()"],
    );
  });

  it("puts a signature spanning several lines on one", () => {
    assert.deepStrictEqual(
      outline([
        "pub fn transfer(",
        "  from: Address, // the sender",
        "  amounts: Pairs<",
        "    AssetName,",
        "    Int,",
        "  >,",
        ") -> Option<Output> {",
        "  None",
        "}",
      ]),
      ["function transfer (from: Address, amounts: Pairs<AssetName, Int>) -> Option<Output>"],
    );
  });

  it("lists constants with their annotation, if any", () => {
    assert.deepStrictEqual(
      outline([
        "const a = 1",
        "",
        "pub const b: ByteArray = #\"abcd\"",
        "",
        "const xs: List<Int> =",
        "  [",
        "    1,",
        "  ]",
      ]),
      ["constant a", "constant b ByteArray", "constant xs List<Int>"],
    );
  });

  it("tells tests and benchmarks from functions", () => {
    assert.deepStrictEqual(
      outline([
        "test add_is_commutative(pair via fuzz.both(fuzz.int(), fuzz.int())) {",
        "  True",
        "}",
        "",
        "test must_fail() fail {",
        "  False",
        "}",
        "",
        "bench add_scaling(n via sampler) {",
        "  n",
        "}",
      ]),
      ["test add_is_commutative test", "test must_fail test", "test add_scaling bench"],
    );
  });

  it("nests handlers under their validator", () => {
    assert.deepStrictEqual(
      outline([
        "validator vesting(owner: VerificationKeyHash) {",
        "  spend(",
        "    datum: Option<Datum>,",
        "    _redeemer: Data,",
        "    _own_ref: OutputReference,",
        "    self: Transaction,",
        "  ) {",
        "    expect Some(Datum { deadline }) = datum",
        "    when deadline is {",
        "      0 -> must_be_signed(self, owner)",
        "      _ -> False",
        "    }",
        "  }",
        "",
        "  mint(_redeemer: Data, _policy: PolicyId, _self: Transaction) {",
        "    todo",
        "  }",
        "",
        "  else(_) {",
        "    fail",
        "  }",
        "}",
      ]),
      [
        "validator vesting (owner: VerificationKeyHash)",
        "  handler spend (datum: Option<Datum>, _redeemer: Data, _own_ref: OutputReference, self: Transaction)",
        "  handler mint (_redeemer: Data, _policy: PolicyId, _self: Transaction)",
        "  handler else (_)",
      ],
    );
  });

  it("supports validators written before Aiken v1.1.0", () => {
    assert.deepStrictEqual(
      outline([
        "validator(utxo_ref: OutputReference) {",
        "  fn f(_redeemer: Data, ctx: ScriptContext) -> Bool {",
        "    True",
        "  }",
        "}",
        "",
        "validator {",
        "  fn spend(_d: Data, _r: Data, _ctx: Data) -> Bool {",
        "    True",
        "  }",
        "}",
      ]),
      [
        "validator validator (utxo_ref: OutputReference)",
        "  handler f (_redeemer: Data, ctx: ScriptContext) -> Bool",
        "validator validator",
        "  handler spend (_d: Data, _r: Data, _ctx: Data) -> Bool",
      ],
    );
  });

  it("nests constructors and their labelled fields under their type", () => {
    assert.deepStrictEqual(
      outline([
        "pub type Action {",
        "  /// Nothing to do.",
        "  Skip",
        "  Pay(Int, ByteArray)",
        "  Lock { until: Int, by: Option<Pair<Int, Int>> }",
        "  Unlock {",
        "    callback: fn(Int, Int) -> Bool,",
        "    proof: ByteArray,",
        "  }",
        "}",
      ]),
      [
        "enum Action",
        "  constructor Skip",
        "  constructor Pay (Int, ByteArray)",
        "  constructor Lock",
        "    field until Int",
        "    field by Option<Pair<Int, Int>>",
        "  constructor Unlock",
        "    field callback fn(Int, Int) -> Bool",
        "    field proof ByteArray",
      ],
    );
  });

  it("puts the fields of a record right under its type", () => {
    const expected = ["struct Datum", "  field owner ByteArray", "  field deadline Int"];

    assert.deepStrictEqual(
      outline(["pub type Datum {", "  owner: ByteArray,", "  deadline: Int,", "}"]),
      expected,
    );
    assert.deepStrictEqual(
      outline([
        "pub type Datum {",
        "  Datum { owner: ByteArray, deadline: Int }",
        "}",
      ]),
      expected,
    );
  });

  it("keeps a sole constructor named differently from its type", () => {
    assert.deepStrictEqual(
      outline(["opaque type Wrapped<a> {", "  Wrap { inner: a }", "}", "", "type Id {", "  Id(Int)", "}"]),
      ["struct Wrapped", "  constructor Wrap", "    field inner a", "struct Id (Int)"],
    );
  });

  it("shows what a type alias stands for", () => {
    assert.deepStrictEqual(
      outline(["pub type Lovelace = Int", "", "type Balances<k> =", "  Pairs<k, Int>"]),
      ["alias Lovelace Int", "alias Balances Pairs<k, Int>"],
    );
  });

  it("ignores declarations in comments and anything nested", () => {
    assert.deepStrictEqual(
      outline([
        "// fn commented() {}",
        "/// type Doc = Int",
        "fn real() {",
        "  let callback = fn(x) { x }",
        "  const_like",
        "}",
        "  const indented = 1",
      ]),
      ["function real ()"],
    );
  });

  it("is not fooled by brackets in strings and comments", () => {
    assert.deepStrictEqual(
      outline([
        "validator v {",
        "  mint(_r: Data, _p: PolicyId, _self: Transaction) {",
        "    trace @\"}\" // }",
        "    True",
        "  }",
        "",
        "  else(_) {",
        "    fail",
        "  }",
        "}",
      ]),
      [
        "validator v",
        "  handler mint (_r: Data, _p: PolicyId, _self: Transaction)",
        "  handler else (_)",
      ],
    );
  });

  it("spans whole declarations, without what documents the next one", () => {
    const symbols = extractOutline(
      [
        "/// Adds.",
        "pub fn add(a: Int, b: Int) -> Int {",
        "  a + b",
        "}",
        "",
        "/// A point.",
        "pub type Point {",
        "  x: Int,",
        "  y: Int,",
        "}",
        "",
        "validator v {",
        "  else(_) {",
        "    fail",
        "  }",
        "}",
        "",
      ].join("\n"),
    );

    assert.deepStrictEqual(span(find(symbols, "add")), [1, 0, 3, 1]);
    assert.deepStrictEqual(span(find(symbols, "Point")), [6, 0, 9, 1]);
    assert.deepStrictEqual(span(find(symbols, "y")), [8, 2, 8, 8]);
    assert.deepStrictEqual(span(find(symbols, "v")), [11, 0, 15, 1]);
    assert.deepStrictEqual(span(find(symbols, "else")), [12, 2, 14, 3]);
  });

  it("selects the name of each symbol", () => {
    const symbols = extractOutline(
      [
        "pub fn add(a: Int) -> Int {",
        "  a",
        "}",
        "",
        "validator {",
        "  fn f(_ctx: Data) -> Bool {",
        "    True",
        "  }",
        "}",
        "",
        "type T {",
        "  A { b: Int }",
        "}",
      ].join("\n"),
    );
    const selection = (name: string) => {
      const { start, end } = find(symbols, name).selectionRange;
      return [start.line, start.character, end.character];
    };

    assert.deepStrictEqual(selection("add"), [0, 7, 10]);
    assert.deepStrictEqual(selection("validator"), [4, 0, 9]);
    assert.deepStrictEqual(selection("f"), [5, 5, 6]);
    assert.deepStrictEqual(selection("T"), [10, 5, 6]);
    assert.deepStrictEqual(selection("A"), [11, 2, 3]);
    assert.deepStrictEqual(selection("b"), [11, 6, 7]);
  });

  it("keeps the rest of the outline while a declaration is being typed", () => {
    assert.deepStrictEqual(
      outline([
        "fn",
        "",
        "pub fn half(a: Int",
        "",
        "type",
        "",
        "type Open {",
        "  A {",
        "",
        "validator open {",
        "  spend(datum: Option<Data>",
        "",
        "const",
        "",
        "pub const done: Int = 1",
      ]),
      [
        "function half (a: Int",
        "struct Open",
        "  constructor A",
        "validator open",
        "  handler spend (datum: Option<Data>",
        "constant done Int",
      ],
    );
  });

  it("handles CRLF line endings", () => {
    const symbols = extractOutline("fn a() {\r\n  1\r\n}\r\n\r\nconst b: Int = 2\r\n");
    assert.deepStrictEqual(render(symbols), ["function a ()", "constant b Int"]);
    assert.deepStrictEqual(span(symbols[0]), [0, 0, 2, 1]);
  });
});
