import { xdr, Address } from "@stellar/stellar-sdk";
import { EventDecoder } from "../src/decoder";
import { ArgEncoder } from "../src/encoder";
import { ContractEvent } from "../src/types";
import { isDecodedVoid, isDecodedNumber } from "../src/decoded-value";

/**
 * Helpers to build real XDR ScVal fixtures
 */
function makeSymbolXdr(value: string): string {
  return xdr.ScVal.scvSymbol(value).toXDR("base64");
}

function makeBoolXdr(value: boolean): string {
  return xdr.ScVal.scvBool(value).toXDR("base64");
}

function makeU32Xdr(value: number): string {
  return xdr.ScVal.scvU32(value).toXDR("base64");
}

function makeI32Xdr(value: number): string {
  return xdr.ScVal.scvI32(value).toXDR("base64");
}

function makeAddressXdr(value: string): string {
  return Address.fromString(value).toScVal().toXDR("base64");
}

function makeVoidXdr(): string {
  return xdr.ScVal.scvVoid().toXDR("base64");
}

function makeStringXdr(value: string): string {
  return xdr.ScVal.scvString(Buffer.from(value)).toXDR("base64");
}

function makeVecXdr(items: xdr.ScVal[]): string {
  return xdr.ScVal.scvVec(items).toXDR("base64");
}

function makeMapXdr(entries: Array<[string, xdr.ScVal]>): string {
  const mapEntries = entries.map(
    ([key, val]) =>
      new xdr.ScMapEntry({
        key: xdr.ScVal.scvSymbol(key),
        val,
      })
  );
  return xdr.ScVal.scvMap(mapEntries).toXDR("base64");
}

function makeEvent(topics: string[], data: string): ContractEvent {
  return {
    ledger: 100,
    ledgerClosedAt: "2024-01-01T00:00:00Z",
    contractId: "CTEST",
    id: "1",
    type: "contract",
    topics,
    data,
  };
}

describe("EventDecoder", () => {
  let decoder: EventDecoder;

  beforeEach(() => {
    decoder = new EventDecoder();
  });

  describe("decodeTopics", () => {
    it("decodes a single symbol topic", () => {
      const event = makeEvent([makeSymbolXdr("transfer")], makeVoidXdr());
      const result = decoder.decode(event);
      expect(result.decodedTopics).toEqual(["transfer"]);
    });

    it("decodes multiple topics", () => {
      const event = makeEvent([makeSymbolXdr("mint"), makeSymbolXdr("token")], makeVoidXdr());
      const result = decoder.decode(event);
      expect(result.decodedTopics).toEqual(["mint", "token"]);
    });

    it("returns decode error string for invalid base64 topics without throwing", () => {
      const event = makeEvent(["not-valid-xdr"], makeVoidXdr());
      const result = decoder.decode(event);
      expect(result.decodedTopics?.[0]).toBe("[decode error]");
    });

    it("decodes an event whose topics array is just the event name (issue #121)", () => {
      // An event published with only its name as a topic — e.g.
      // `env.events().publish((symbol_short!("paused"),), data)` — arrives
      // with a one-element topics array. Nothing about it is special-cased,
      // so it must decode like any other: exactly one topic, the payload
      // intact, every other field carried over.
      const PAUSER = "GACP4WS6CA6GPH7NWEPY6AKRTNQSRAL7KB2SDYEKNN7YMMCYGKKI2HE4";
      const event = makeEvent(
        [makeSymbolXdr("paused")],
        makeMapXdr([
          ["by", Address.fromString(PAUSER).toScVal()],
          ["ledger", xdr.ScVal.scvU32(42)],
        ])
      );

      const result = decoder.decode(event);

      expect(result.decodedTopics).toEqual(["paused"]);
      expect(result.decodedData).toEqual({ by: PAUSER, ledger: 42 });
      expect(result.topics).toEqual(event.topics);
      expect(result.data).toBe(event.data);
      expect(result.contractId).toBe(event.contractId);
      expect(decoder.decodeMany([event])[0].decodedTopics).toEqual(["paused"]);
    });

    it("returns empty array for empty topics", () => {
      const event = makeEvent([], makeVoidXdr());
      const result = decoder.decode(event);
      expect(result.decodedTopics).toEqual([]);
    });
  });

  describe("decodeData", () => {
    it("decodes a boolean true value", () => {
      const event = makeEvent([], makeBoolXdr(true));
      expect(decoder.decode(event).decodedData).toBe(true);
    });

    it("decodes a boolean false value", () => {
      const event = makeEvent([], makeBoolXdr(false));
      expect(decoder.decode(event).decodedData).toBe(false);
    });

    it("decodes a void value as null", () => {
      const event = makeEvent([], makeVoidXdr());
      expect(decoder.decode(event).decodedData).toBeNull();
    });

    it("decodes a u32 integer", () => {
      const event = makeEvent([], makeU32Xdr(42));
      expect(decoder.decode(event).decodedData).toBe(42);
    });

    it("decodes an i32 negative integer", () => {
      const event = makeEvent([], makeI32Xdr(-7));
      expect(decoder.decode(event).decodedData).toBe(-7);
    });

    it("decodes a string value", () => {
      const event = makeEvent([], makeStringXdr("hello soroban"));
      expect(decoder.decode(event).decodedData).toBe("hello soroban");
    });

    it("decodes a vec of u32 values", () => {
      const event = makeEvent(
        [],
        makeVecXdr([xdr.ScVal.scvU32(1), xdr.ScVal.scvU32(2), xdr.ScVal.scvU32(3)])
      );
      expect(decoder.decode(event).decodedData).toEqual([1, 2, 3]);
    });

    it("decodes a map into a plain object", () => {
      const event = makeEvent(
        [],
        makeMapXdr([
          ["amount", xdr.ScVal.scvU32(1000)],
          ["fee", xdr.ScVal.scvU32(10)],
        ])
      );
      expect(decoder.decode(event).decodedData).toEqual({ amount: 1000, fee: 10 });
    });

    it("does not collide two distinct non-primitive map keys into the same string key", () => {
      // Confirmed live: a Vec key [1, 2] and a Vec key ["1,2"] both
      // stringify to the identical JS object key "1,2" via bare String()
      // coercion, so the second entry silently overwrote the first and one
      // of the two distinct map entries was lost entirely — no error, no
      // warning, just a map with fewer entries than the contract emitted.
      const key1 = xdr.ScVal.scvVec([xdr.ScVal.scvU32(1), xdr.ScVal.scvU32(2)]);
      const key2 = xdr.ScVal.scvVec([xdr.ScVal.scvString(Buffer.from("1,2"))]);
      const map = xdr.ScVal.scvMap([
        new xdr.ScMapEntry({ key: key1, val: xdr.ScVal.scvU32(100) }),
        new xdr.ScMapEntry({ key: key2, val: xdr.ScVal.scvU32(200) }),
      ]);
      const event = makeEvent([], map.toXDR("base64"));
      const decoded = decoder.decode(event).decodedData as Record<string, unknown>;
      expect(Object.keys(decoded)).toHaveLength(2);
      expect(Object.values(decoded).sort()).toEqual([100, 200]);
    });

    it("still uses plain, unquoted string keys for ordinary Symbol/string map keys", () => {
      // The fix for non-primitive keys above must not change the common
      // case — a real contract's Map<Symbol, T> should still decode with
      // clean keys like "amount", not '"amount"'.
      const event = makeEvent(
        [],
        makeMapXdr([["amount", xdr.ScVal.scvU32(1000)]])
      );
      const decoded = decoder.decode(event).decodedData as Record<string, unknown>;
      expect(Object.keys(decoded)).toEqual(["amount"]);
    });

    it("decodes an account address (G...) to its strkey string", () => {
      const address = "GACP4WS6CA6GPH7NWEPY6AKRTNQSRAL7KB2SDYEKNN7YMMCYGKKI2HE4";
      const event = makeEvent([], makeAddressXdr(address));
      expect(decoder.decode(event).decodedData).toBe(address);
    });

    it("decodes a contract address (C...) to its strkey string", () => {
      const address = "CB5YCY5CYLNO3PTH3OXQKKT6XFXTSNIOYSC5B65XE4ZZE6MVIWGD2LNH";
      const event = makeEvent([], makeAddressXdr(address));
      expect(decoder.decode(event).decodedData).toBe(address);
    });

    it("returns decode error string for invalid base64 data without throwing", () => {
      const event = makeEvent([], "not-valid-xdr");
      const result = decoder.decode(event);
      expect(result.decodedData).toBe("[decode error]");
    });

    it("decodes a contract error as 'Error(Contract, #N)', matching the Stellar CLI's own format", () => {
      // Previously fell through to the default case as "[unsupported:
      // scvError]" — a real gap: scvError genuinely appears in diagnostic
      // event data from real failed invocations (confirmed live against
      // testnet), not just a theoretical type nobody emits.
      const xdrStr = xdr.ScVal.scvError(xdr.ScError.sceContract(6)).toXDR("base64");
      const event = makeEvent([], xdrStr);
      expect(decoder.decode(event).decodedData).toBe("Error(Contract, #6)");
    });

    it("decodes a host error as 'Error(Type, Code)', matching the Stellar CLI's own format", () => {
      const xdrStr = xdr.ScVal
        .scvError(xdr.ScError.sceWasmVm(xdr.ScErrorCode.scecMissingValue()))
        .toXDR("base64");
      const event = makeEvent([], xdrStr);
      expect(decoder.decode(event).decodedData).toBe("Error(WasmVm, MissingValue)");
    });

    it("decodes every ScError host-error variant without throwing", () => {
      const variants: Array<[string, xdr.ScError]> = [
        ["sceContext", xdr.ScError.sceContext(xdr.ScErrorCode.scecInvalidAction())],
        ["sceStorage", xdr.ScError.sceStorage(xdr.ScErrorCode.scecMissingValue())],
        ["sceObject", xdr.ScError.sceObject(xdr.ScErrorCode.scecUnexpectedType())],
        ["sceCrypto", xdr.ScError.sceCrypto(xdr.ScErrorCode.scecInvalidInput())],
        ["sceEvents", xdr.ScError.sceEvents(xdr.ScErrorCode.scecExceededLimit())],
        ["sceBudget", xdr.ScError.sceBudget(xdr.ScErrorCode.scecExceededLimit())],
        ["sceValue", xdr.ScError.sceValue(xdr.ScErrorCode.scecUnexpectedSize())],
        ["sceAuth", xdr.ScError.sceAuth(xdr.ScErrorCode.scecInvalidAction())],
      ];
      for (const [, scError] of variants) {
        const xdrStr = xdr.ScVal.scvError(scError).toXDR("base64");
        const event = makeEvent([], xdrStr);
        const result = decoder.decode(event).decodedData;
        expect(typeof result).toBe("string");
        expect(result).not.toContain("unsupported");
      }
    });

    it("decodes a Timepoint as a string, matching how u64 is decoded", () => {
      // Previously fell through to the default case as "[unsupported:
      // scvTimepoint]" — BindingGenerator already maps a spec's Timepoint
      // type to TS `string`, but nothing actually decoded a real one.
      const xdrStr = xdr.ScVal.scvTimepoint(new xdr.TimePoint(1_700_000_000)).toXDR("base64");
      const event = makeEvent([], xdrStr);
      expect(decoder.decode(event).decodedData).toBe("1700000000");
    });

    it("decodes a Duration as a string, matching how u64 is decoded", () => {
      const xdrStr = xdr.ScVal.scvDuration(new xdr.Duration(86_400)).toXDR("base64");
      const event = makeEvent([], xdrStr);
      expect(decoder.decode(event).decodedData).toBe("86400");
    });

    // u128/i128 were previously only exercised indirectly, via encoder
    // tests' round-trip through the decoder — nothing in this file tested
    // the decoder's own u128ToBigInt/i128ToBigInt directly with a real
    // fixture spanning both 64-bit halves.
    it("decodes a scvU128 spanning both 64-bit halves", () => {
      const parts = new xdr.UInt128Parts({ hi: new xdr.Uint64(1n), lo: new xdr.Uint64(2n) });
      const xdrStr = xdr.ScVal.scvU128(parts).toXDR("base64");
      const event = makeEvent([], xdrStr);
      // 1 * 2^64 + 2
      expect(decoder.decode(event).decodedData).toBe("18446744073709551618");
    });

    it("decodes a negative scvI128 spanning both 64-bit halves", () => {
      const parts = new xdr.Int128Parts({ hi: new xdr.Int64(-1n), lo: new xdr.Uint64(0n) });
      const xdrStr = xdr.ScVal.scvI128(parts).toXDR("base64");
      const event = makeEvent([], xdrStr);
      // hi=-1, lo=0 is the two's-complement representation of -2^64
      expect(decoder.decode(event).decodedData).toBe("-18446744073709551616");
    });

    it("decodes a scvU256 spanning all four 64-bit segments", () => {
      // Previously fell through as "[unsupported: scvU256]".
      const parts = new xdr.UInt256Parts({
        hiHi: new xdr.Uint64(1n),
        hiLo: new xdr.Uint64(0n),
        loHi: new xdr.Uint64(0n),
        loLo: new xdr.Uint64(2n),
      });
      const xdrStr = xdr.ScVal.scvU256(parts).toXDR("base64");
      const event = makeEvent([], xdrStr);
      // 1 * 2^192 + 2
      expect(decoder.decode(event).decodedData).toBe(
        "6277101735386680763835789423207666416102355444464034512898"
      );
    });

    it("decodes a negative scvI256 spanning all four 64-bit segments", () => {
      // Previously fell through as "[unsupported: scvI256]".
      const parts = new xdr.Int256Parts({
        hiHi: new xdr.Int64(-1n),
        hiLo: new xdr.Uint64(0n),
        loHi: new xdr.Uint64(0n),
        loLo: new xdr.Uint64(0n),
      });
      const xdrStr = xdr.ScVal.scvI256(parts).toXDR("base64");
      const event = makeEvent([], xdrStr);
      // hiHi=-1, rest=0 is the two's-complement representation of -2^192
      expect(decoder.decode(event).decodedData).toBe(
        "-6277101735386680763835789423207666416102355444464034512896"
      );
    });

    // The two negative cases above have every lower segment at zero. These
    // cover the other extremes: -1 sets every bit, so each lower segment has
    // to be read as unsigned, and the minimum sets only the sign bit.
    const ALL_ONES = 2n ** 64n - 1n;
    const INT64_MIN = -(2n ** 63n);

    it.each([
      ["-1", -1n, ALL_ONES, "-1"],
      ["the i128 minimum", INT64_MIN, 0n, "-170141183460469231731687303715884105728"],
    ])("decodes scvI128 %s", (_label, hi, lo, expected) => {
      const parts = new xdr.Int128Parts({ hi: new xdr.Int64(hi), lo: new xdr.Uint64(lo) });
      const event = makeEvent([], xdr.ScVal.scvI128(parts).toXDR("base64"));
      expect(decoder.decode(event).decodedData).toBe(expected);
    });

    it.each([
      ["-1", -1n, ALL_ONES, "-1"],
      [
        "the i256 minimum",
        INT64_MIN,
        0n,
        "-57896044618658097711785492504343953926634992332820282019728792003956564819968",
      ],
    ])("decodes scvI256 %s", (_label, hiHi, rest, expected) => {
      const parts = new xdr.Int256Parts({
        hiHi: new xdr.Int64(hiHi),
        hiLo: new xdr.Uint64(rest),
        loHi: new xdr.Uint64(rest),
        loLo: new xdr.Uint64(rest),
      });
      const event = makeEvent([], xdr.ScVal.scvI256(parts).toXDR("base64"));
      expect(decoder.decode(event).decodedData).toBe(expected);
    });
  });

  describe("decode", () => {
    it("does not mutate the original event", () => {
      const event = makeEvent([makeSymbolXdr("transfer")], makeVoidXdr());
      const original = { ...event };
      decoder.decode(event);
      expect(event).toEqual(original);
    });

    it("returns a new event object", () => {
      const event = makeEvent([], makeVoidXdr());
      const result = decoder.decode(event);
      expect(result).not.toBe(event);
    });

    it("round-trips a $u64 value encoded by ArgEncoder through EventDecoder", () => {
      const encoded = new ArgEncoder().encode({ $u64: "18446744073709551615" }).toXDR("base64");
      const result = decoder.decode(makeEvent([encoded], encoded));
      expect(result.decodedTopics).toEqual(["18446744073709551615"]);
      expect(result.decodedData).toBe("18446744073709551615");
    });
  });

  describe("decodeMany", () => {
    it("decodes all events in an array", () => {
      const events = [
        makeEvent([makeSymbolXdr("transfer")], makeVoidXdr()),
        makeEvent([makeSymbolXdr("mint")], makeU32Xdr(100)),
      ];
      const results = decoder.decodeMany(events);
      expect(results).toHaveLength(2);
      expect(results[0].decodedTopics).toEqual(["transfer"]);
      expect(results[1].decodedTopics).toEqual(["mint"]);
      expect(results[1].decodedData).toBe(100);
    });

    it("returns an empty array for empty input", () => {
      expect(decoder.decodeMany([])).toEqual([]);
    });

    it("preserves the original input order across differently-typed events", () => {
      const events = [
        makeEvent([makeSymbolXdr("transfer")], makeStringXdr("hello")),
        makeEvent([makeSymbolXdr("mint")], makeU32Xdr(7)),
        makeEvent([makeSymbolXdr("burn")], makeBoolXdr(true)),
      ];
      const results = decoder.decodeMany(events);
      expect(results.map((e) => e.decodedTopics)).toEqual([
        ["transfer"],
        ["mint"],
        ["burn"],
      ]);
      expect(results.map((e) => e.decodedData)).toEqual(["hello", 7, true]);
    });
  });
});

describe("EventDecoder — additional edge cases", () => {
  let decoder: EventDecoder;

  beforeEach(() => {
    decoder = new EventDecoder();
  });

  it("decodes scvBytes as a lowercase hex string", () => {
    const bytes = Buffer.from([0xde, 0xad, 0xbe, 0xef]);
    const xdrVal = xdr.ScVal.scvBytes(bytes).toXDR("base64");
    const event = makeEvent([], xdrVal);
    expect(decoder.decode(event).decodedData).toBe("deadbeef");
  });

  it("decodes a vec of symbols", () => {
    const vec = makeVecXdr([xdr.ScVal.scvSymbol("alpha"), xdr.ScVal.scvSymbol("beta")]);
    const event = makeEvent([], vec);
    expect(decoder.decode(event).decodedData).toEqual(["alpha", "beta"]);
  });

  it("decodes an empty vec as an empty array", () => {
    const vec = xdr.ScVal.scvVec([]).toXDR("base64");
    const event = makeEvent([], vec);
    expect(decoder.decode(event).decodedData).toEqual([]);
  });

  // Issue #61 — explicit empty ScMap decodes to an empty object, not undefined
  it("decodes an empty map as an empty object", () => {
    const map = xdr.ScVal.scvMap([]).toXDR("base64");
    const event = makeEvent([], map);
    expect(decoder.decode(event).decodedData).toEqual({});
  });

  it("decodes a nested map with mixed value types", () => {
    const map = makeMapXdr([
      ["count", xdr.ScVal.scvU32(5)],
      ["label", xdr.ScVal.scvSymbol("active")],
      ["enabled", xdr.ScVal.scvBool(true)],
    ]);
    const event = makeEvent([], map);
    expect(decoder.decode(event).decodedData).toEqual({
      count: 5,
      label: "active",
      enabled: true,
    });
  });

  it("decodes multiple topics of different types", () => {
    const event = makeEvent(
      [makeSymbolXdr("burn"), makeU32Xdr(999), makeBoolXdr(false)],
      makeVoidXdr()
    );
    const result = decoder.decode(event);
    expect(result.decodedTopics).toEqual(["burn", 999, false]);
  });
});

describe("EventDecoder — ArgEncoder round trips", () => {
  it("round-trips a $u32 value encoded by ArgEncoder through EventDecoder", () => {
    const encoded = new ArgEncoder().encode({ $u32: 4294967295 }).toXDR("base64");
    const result = new EventDecoder().decode(makeEvent([encoded], encoded));
    expect(result.decodedTopics).toEqual([4294967295]);
    expect(result.decodedData).toBe(4294967295);
  });

  it("round-trips a $u128 value encoded by ArgEncoder through EventDecoder", () => {
    const encoded = new ArgEncoder().encode({ $u128: "340282366920938463463374607431768211455" }).toXDR("base64");
    const result = new EventDecoder().decode(makeEvent([encoded], encoded));
    expect(result.decodedTopics).toEqual(["340282366920938463463374607431768211455"]);
    expect(result.decodedData).toBe("340282366920938463463374607431768211455");
  });

  it("round-trips a $i64 value encoded by ArgEncoder through EventDecoder", () => {
    const encoded = new ArgEncoder().encode({ $i64: "-9223372036854775808" }).toXDR("base64");
    const result = new EventDecoder().decode(makeEvent([encoded], encoded));
    expect(result.decodedTopics).toEqual(["-9223372036854775808"]);
    expect(result.decodedData).toBe("-9223372036854775808");
  });

  // Issue #79 — round-trip test for $i128 through EventDecoder
  it("round-trips a $i128 value encoded by ArgEncoder through EventDecoder", () => {
    const encoded = new ArgEncoder().encode("-170141183460469231731687303715884105728").toXDR("base64");
    const result = new EventDecoder().decode(makeEvent([encoded], encoded));
    expect(result.decodedTopics).toEqual(["-170141183460469231731687303715884105728"]);
    expect(result.decodedData).toBe("-170141183460469231731687303715884105728");
  });

  // Issue #83 — round-trip test for $timepoint through EventDecoder
  it("round-trips a $timepoint value encoded by ArgEncoder through EventDecoder", () => {
    const encoded = new ArgEncoder().encode({ $timepoint: 1_700_000_000 }).toXDR("base64");
    const result = new EventDecoder().decode(makeEvent([encoded], encoded));
    expect(result.decodedTopics).toEqual(["1700000000"]);
    expect(result.decodedData).toBe("1700000000");
  });

  // Issue #84 — round-trip test for $duration through EventDecoder
  it("round-trips a $duration value encoded by ArgEncoder through EventDecoder", () => {
    const encoded = new ArgEncoder().encode({ $duration: 86_400 }).toXDR("base64");
    const result = new EventDecoder().decode(makeEvent([encoded], encoded));
    expect(result.decodedTopics).toEqual(["86400"]);
    expect(result.decodedData).toBe("86400");
  });

  // Issue #77 — full encode-then-decode round-trip for a $u256 value
  it("round-trips a $u256 value encoded by ArgEncoder through EventDecoder", () => {
    const u256max =
      "115792089237316195423570985008687907853269984665640564039457584007913129639935";
    const encoded = new ArgEncoder().encode({ $u256: u256max }).toXDR("base64");
    const result = new EventDecoder().decode(makeEvent([encoded], encoded));
    expect(result.decodedTopics).toEqual([u256max]);
    expect(result.decodedData).toBe(u256max);
  });

  it("round-trips a $bytes value encoded by ArgEncoder through EventDecoder", () => {
    const hash = "ab".repeat(32);
    const encoded = new ArgEncoder().encode({ $bytes: hash }).toXDR("base64");
    const result = new EventDecoder().decode(makeEvent([encoded], encoded));
    expect(result.decodedTopics).toEqual([hash]);
    expect(result.decodedData).toBe(hash);
  });

  it("round-trips a $string value encoded by ArgEncoder through EventDecoder", () => {
    // Without the hint, this short identifier-like value would infer as a Symbol.
    const value = "upgrade_treasury";
    const encoded = new ArgEncoder().encode({ $string: value }).toXDR("base64");
    expect(xdr.ScVal.fromXDR(encoded, "base64").switch().name).toBe("scvString");
    const result = new EventDecoder().decode(makeEvent([encoded], encoded));
    expect(result.decodedTopics).toEqual([value]);
    expect(result.decodedData).toBe(value);
  });

  it("round-trips a $i256 value encoded by ArgEncoder through EventDecoder", () => {
    // One below i128::MIN, so it needs the full 256-bit ScVal.
    const value = "-170141183460469231731687303715884105729";
    const encoded = new ArgEncoder().encode({ $i256: value }).toXDR("base64");
    expect(xdr.ScVal.fromXDR(encoded, "base64").switch().name).toBe("scvI256");
    const result = new EventDecoder().decode(makeEvent([encoded], encoded));
    expect(result.decodedTopics).toEqual([value]);
    expect(result.decodedData).toBe(value);
  });
});

describe("EventDecoder — type-guard integration", () => {
  let decoder: EventDecoder;

  beforeEach(() => {
    decoder = new EventDecoder();
  });

  it("decoded void value passes isDecodedVoid check", () => {
    const event = makeEvent([], makeVoidXdr());
    const result = decoder.decode(event);
    expect(isDecodedVoid(result.decodedData)).toBe(true);
  });

  it("decoded u32 value passes isDecodedNumber check", () => {
    const event = makeEvent([], makeU32Xdr(99));
    const result = decoder.decode(event);
    expect(isDecodedNumber(result.decodedData)).toBe(true);
  });
});

describe("EventDecoder deeply nested values", () => {
  it("decodes a Vec of Vec of Map at every level", () => {
    const entry = (key: string, val: xdr.ScVal) =>
      new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(key), val });
    const nested = xdr.ScVal.scvVec([
      xdr.ScVal.scvVec([
        xdr.ScVal.scvMap([
          entry("amount", xdr.ScVal.scvU32(7)),
          entry("ok", xdr.ScVal.scvBool(true)),
        ]),
      ]),
      xdr.ScVal.scvVec([
        xdr.ScVal.scvMap([
          entry("tags", xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("a"), xdr.ScVal.scvVoid()])),
        ]),
        xdr.ScVal.scvMap([]),
      ]),
      xdr.ScVal.scvVec([]),
    ]);

    expect(new EventDecoder().decodeData(nested.toXDR("base64"))).toEqual([
      [{ amount: 7, ok: true }],
      [{ tags: ["a", null] }, {}],
      [],
    ]);
  });
});

describe("EventDecoder.scValToJs purity", () => {
  it("decodes the same ScVal twice to identical results without mutating it", () => {
    const entry = (key: string, val: xdr.ScVal) =>
      new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(key), val });
    const val = xdr.ScVal.scvMap([
      entry(
        "amount",
        xdr.ScVal.scvI128(
          new xdr.Int128Parts({ hi: xdr.Int64.fromString("-1"), lo: xdr.Uint64.fromString("5") })
        )
      ),
      entry("hash", xdr.ScVal.scvBytes(Buffer.from("deadbeef", "hex"))),
      entry("memo", xdr.ScVal.scvString(Buffer.from("hello"))),
      entry("tags", xdr.ScVal.scvVec([xdr.ScVal.scvU32(1), xdr.ScVal.scvVoid()])),
    ]);
    const before = val.toXDR("base64");
    const decoder = new EventDecoder();

    const first = decoder.scValToJs(val);
    const second = decoder.scValToJs(val);

    expect(first).toEqual({
      amount: "-18446744073709551611",
      hash: "deadbeef",
      memo: "hello",
      tags: [1, null],
    });
    expect(second).toEqual(first);
    expect(val.toXDR("base64")).toBe(before);
  });
});

// Issue #42 — EventDecoder.summarize: plain-object summary for events with a known topic schema
describe("EventDecoder.summarize", () => {
  let decoder: EventDecoder;

  // Addresses from the token contract's transfer event shape
  const FROM = "GACP4WS6CA6GPH7NWEPY6AKRTNQSRAL7KB2SDYEKNN7YMMCYGKKI2HE4";
  const TO   = "GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGZDD2HQFZLRMHBF5SV6Q2";

  function makeTransferEvent(): ContractEvent {
    // Mimics a token contract "transfer" event:
    // topics = [name:"transfer", from, to], data = amount (u128)
    const amount = new xdr.UInt128Parts({
      hi: new xdr.Uint64(0n),
      lo: new xdr.Uint64(1_000_000n),
    });
    return makeEvent(
      [
        makeSymbolXdr("transfer"),
        makeAddressXdr(FROM),
        makeAddressXdr(TO),
      ],
      xdr.ScVal.scvU128(amount).toXDR("base64")
    );
  }

  it("returns a plain object with event name, schema fields, and data", () => {
    const result = decoder.summarize(makeTransferEvent(), ["from", "to"]);
    expect(result).toEqual({
      transfer: "transfer",
      from: FROM,
      to: TO,
      data: "1000000",
    });
  });

  it("works with an empty schema (event name + data only)", () => {
    const event = makeEvent([makeSymbolXdr("paused")], makeVoidXdr());
    const result = decoder.summarize(event, []);
    expect(result).toEqual({ paused: "paused", data: null });
  });

  it("does not affect decode() or decodeMany() — summarize is opt-in", () => {
    const event = makeTransferEvent();
    const decoded = decoder.decode(event);
    expect(decoded.decodedTopics).toEqual(["transfer", FROM, TO]);
    expect(decoded.decodedData).toBe("1000000");
  });

  beforeEach(() => {
    decoder = new EventDecoder();
  });
});

// Issue #23 — deterministic property-based fuzz test for EventDecoder.scValToJs
describe("EventDecoder.scValToJs property-based fuzzing (#23)", () => {
  const FUZZ_SEED = 0x53435641; // "SCVA"
  const SUPPORTED_RUNS = 200;
  const UNSUPPORTED_RUNS = 120;
  const MAX_DEPTH = 4;

  /** Mulberry32 deterministic PRNG so every CI run exercises the exact same cases. */
  function createRng(seed: number): () => number {
    let state = seed >>> 0;
    return (): number => {
      state = (state + 0x6d2b79f5) >>> 0;
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function randInt(rng: () => number, min: number, maxInclusive: number): number {
    return min + Math.floor(rng() * (maxInclusive - min + 1));
  }

  function randBytes(rng: () => number, length: number): Buffer {
    const buf = Buffer.alloc(length);
    for (let i = 0; i < length; i++) {
      buf[i] = randInt(rng, 0, 255);
    }
    return buf;
  }

  function randUint64(rng: () => number): xdr.Uint64 {
    const hi = BigInt(randInt(rng, 0, 0xffffffff));
    const lo = BigInt(randInt(rng, 0, 0xffffffff));
    return new xdr.Uint64((hi << 32n) | lo);
  }

  function randInt64(rng: () => number): xdr.Int64 {
    const raw = (BigInt(randInt(rng, 0, 0xffffffff)) << 32n) | BigInt(randInt(rng, 0, 0xffffffff));
    const signed = raw >= 2n ** 63n ? raw - 2n ** 64n : raw;
    return new xdr.Int64(signed);
  }

  const SYMBOL_CHARS = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_";

  function randSymbol(rng: () => number): string {
    const len = randInt(rng, 1, 24);
    let out = "s";
    for (let i = 1; i < len; i++) {
      out += SYMBOL_CHARS[randInt(rng, 0, SYMBOL_CHARS.length - 1)];
    }
    return out;
  }

  const HOST_ERROR_CTORS: Array<(code: xdr.ScErrorCode) => xdr.ScError> = [
    (c): xdr.ScError => xdr.ScError.sceWasmVm(c),
    (c): xdr.ScError => xdr.ScError.sceContext(c),
    (c): xdr.ScError => xdr.ScError.sceStorage(c),
    (c): xdr.ScError => xdr.ScError.sceObject(c),
    (c): xdr.ScError => xdr.ScError.sceCrypto(c),
    (c): xdr.ScError => xdr.ScError.sceEvents(c),
    (c): xdr.ScError => xdr.ScError.sceBudget(c),
    (c): xdr.ScError => xdr.ScError.sceValue(c),
    (c): xdr.ScError => xdr.ScError.sceAuth(c),
  ];
  const ERROR_CODES: xdr.ScErrorCode[] = [
    xdr.ScErrorCode.scecArithDomain(),
    xdr.ScErrorCode.scecIndexBounds(),
    xdr.ScErrorCode.scecInvalidInput(),
    xdr.ScErrorCode.scecMissingValue(),
    xdr.ScErrorCode.scecExistingValue(),
    xdr.ScErrorCode.scecExceededLimit(),
    xdr.ScErrorCode.scecInvalidAction(),
    xdr.ScErrorCode.scecInternalError(),
    xdr.ScErrorCode.scecUnexpectedType(),
    xdr.ScErrorCode.scecUnexpectedSize(),
  ];

  function randAddressScVal(rng: () => number): xdr.ScVal {
    const hash = randBytes(rng, 32) as unknown as xdr.Hash;
    switch (randInt(rng, 0, 4)) {
      case 0:
        return Address.account(randBytes(rng, 32)).toScVal();
      case 1:
        return Address.contract(randBytes(rng, 32)).toScVal();
      case 2:
        return xdr.ScVal.scvAddress(
          xdr.ScAddress.scAddressTypeMuxedAccount(
            new xdr.MuxedEd25519Account({ id: randUint64(rng), ed25519: randBytes(rng, 32) })
          )
        );
      case 3:
        return xdr.ScVal.scvAddress(
          xdr.ScAddress.scAddressTypeClaimableBalance(
            xdr.ClaimableBalanceId.claimableBalanceIdTypeV0(randBytes(rng, 32))
          )
        );
      default:
        return xdr.ScVal.scvAddress(xdr.ScAddress.scAddressTypeLiquidityPool(hash));
    }
  }

  function randSupportedLeaf(rng: () => number): xdr.ScVal {
    switch (randInt(rng, 0, 16)) {
      case 0:
        return xdr.ScVal.scvBool(rng() < 0.5);
      case 1:
        return xdr.ScVal.scvVoid();
      case 2:
        return xdr.ScVal.scvU32(randInt(rng, 0, 0xffffffff));
      case 3:
        return xdr.ScVal.scvI32(randInt(rng, -0x80000000, 0x7fffffff));
      case 4:
        return xdr.ScVal.scvU64(randUint64(rng));
      case 5:
        return xdr.ScVal.scvI64(randInt64(rng));
      case 6:
        return xdr.ScVal.scvTimepoint(randUint64(rng));
      case 7:
        return xdr.ScVal.scvDuration(randUint64(rng));
      case 8:
        return xdr.ScVal.scvU128(
          new xdr.UInt128Parts({ hi: randUint64(rng), lo: randUint64(rng) })
        );
      case 9:
        return xdr.ScVal.scvI128(new xdr.Int128Parts({ hi: randInt64(rng), lo: randUint64(rng) }));
      case 10:
        return xdr.ScVal.scvU256(
          new xdr.UInt256Parts({
            hiHi: randUint64(rng),
            hiLo: randUint64(rng),
            loHi: randUint64(rng),
            loLo: randUint64(rng),
          })
        );
      case 11:
        return xdr.ScVal.scvI256(
          new xdr.Int256Parts({
            hiHi: randInt64(rng),
            hiLo: randUint64(rng),
            loHi: randUint64(rng),
            loLo: randUint64(rng),
          })
        );
      case 12: {
        if (rng() < 0.25) {
          return xdr.ScVal.scvError(xdr.ScError.sceContract(randInt(rng, 0, 10000)));
        }
        const ctor = HOST_ERROR_CTORS[randInt(rng, 0, HOST_ERROR_CTORS.length - 1)];
        const code = ERROR_CODES[randInt(rng, 0, ERROR_CODES.length - 1)];
        return xdr.ScVal.scvError(ctor(code));
      }
      case 13:
        return randAddressScVal(rng);
      case 14:
        return xdr.ScVal.scvSymbol(randSymbol(rng));
      case 15:
        return xdr.ScVal.scvString(Buffer.from(`str-${randSymbol(rng)}-${randInt(rng, 0, 9999)}`));
      default:
        return xdr.ScVal.scvBytes(randBytes(rng, randInt(rng, 0, 48)));
    }
  }

  function randUnsupportedLeaf(rng: () => number): { val: xdr.ScVal; expected: string } {
    switch (randInt(rng, 0, 2)) {
      case 0:
        return {
          val: xdr.ScVal.scvContractInstance(
            new xdr.ScContractInstance({
              executable: xdr.ContractExecutable.contractExecutableStellarAsset(),
              storage: null,
            })
          ),
          expected: "[unsupported: scvContractInstance]",
        };
      case 1:
        return {
          val: xdr.ScVal.scvLedgerKeyContractInstance(),
          expected: "[unsupported: scvLedgerKeyContractInstance]",
        };
      default:
        return {
          val: xdr.ScVal.scvLedgerKeyNonce(new xdr.ScNonceKey({ nonce: randInt64(rng) })),
          expected: "[unsupported: scvLedgerKeyNonce]",
        };
    }
  }

  function randSupportedTree(rng: () => number, depth: number): xdr.ScVal {
    if (depth >= MAX_DEPTH || (depth > 0 && rng() < 0.55)) {
      return randSupportedLeaf(rng);
    }
    if (rng() < 0.5) {
      if (rng() < 0.1) return xdr.ScVal.scvVec(null);
      const len = randInt(rng, 0, 4);
      const items = Array.from({ length: len }, () => randSupportedTree(rng, depth + 1));
      return xdr.ScVal.scvVec(items);
    }
    if (rng() < 0.1) return xdr.ScVal.scvMap(null);
    const len = randInt(rng, 0, 4);
    const entries = Array.from(
      { length: len },
      () =>
        new xdr.ScMapEntry({
          key: rng() < 0.8 ? randSupportedLeaf(rng) : randSupportedTree(rng, depth + 1),
          val: randSupportedTree(rng, depth + 1),
        })
    );
    return xdr.ScVal.scvMap(entries);
  }

  function collectUnsupportedStrings(decoded: unknown): string[] {
    if (typeof decoded === "string") {
      return decoded.startsWith("[unsupported:") || decoded === "[decode error]" ? [decoded] : [];
    }
    if (Array.isArray(decoded)) {
      return decoded.flatMap((item) => collectUnsupportedStrings(item));
    }
    if (decoded !== null && typeof decoded === "object") {
      return Object.entries(decoded).flatMap(([k, v]) => [
        ...collectUnsupportedStrings(k),
        ...collectUnsupportedStrings(v),
      ]);
    }
    return [];
  }

  it("decodes 200 seeded random nested ScVal trees built from real XDR without throwing or emitting unsupported markers", () => {
    const decoder = new EventDecoder();
    const rng = createRng(FUZZ_SEED);

    for (let i = 0; i < SUPPORTED_RUNS; i++) {
      const built = randSupportedTree(rng, 0);
      const base64 = built.toXDR("base64");
      const parsed = xdr.ScVal.fromXDR(base64, "base64");

      try {
        const decoded = decoder.scValToJs(parsed);
        const viaEvent = decoder.decodeData(base64);

        expect(decoded).toEqual(viaEvent);
        expect(parsed.toXDR("base64")).toBe(base64);
        expect(collectUnsupportedStrings(decoded)).toEqual([]);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new Error(
          `scValToJs fuzz failure at case #${i} (seed=0x${FUZZ_SEED.toString(16)}, root=${parsed.switch().name}, xdr=${base64}): ${msg}`
        );
      }
    }
  });

  it("returns '[unsupported: ...]' without throwing only when genuinely unsupported XDR ScVal types appear in random trees", () => {
    const decoder = new EventDecoder();
    const rng = createRng(FUZZ_SEED ^ 0x9e3779b9);

    for (let i = 0; i < UNSUPPORTED_RUNS; i++) {
      const { val: unsupported, expected } = randUnsupportedLeaf(rng);
      const wrapped =
        i % 3 === 0
          ? unsupported
          : i % 3 === 1
            ? xdr.ScVal.scvVec([randSupportedTree(rng, 1), unsupported, randSupportedLeaf(rng)])
            : xdr.ScVal.scvMap([
                new xdr.ScMapEntry({
                  key: xdr.ScVal.scvSymbol("ok"),
                  val: randSupportedTree(rng, 1),
                }),
                new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol("unsupported"), val: unsupported }),
              ]);
      const base64 = wrapped.toXDR("base64");
      const parsed = xdr.ScVal.fromXDR(base64, "base64");

      try {
        const decoded = decoder.scValToJs(parsed);
        expect(collectUnsupportedStrings(decoded)).toEqual([expected]);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new Error(
          `scValToJs unsupported-variant fuzz failure at case #${i} (xdr=${base64}): ${msg}`
        );
      }
    }
  });
});
