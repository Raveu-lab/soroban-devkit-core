import { xdr } from "@stellar/stellar-sdk";
import { ArgEncoder } from "../src/encoder";
import { EventDecoder } from "../src/decoder";

/**
 * Round-trip every case through the existing, already-tested EventDecoder —
 * this project avoids mocking the Stellar SDK, so the decoder is the oracle.
 */
function roundTrip(val: xdr.ScVal): unknown {
  const decoder = new EventDecoder();
  return decoder.decodeData(val.toXDR("base64"));
}

describe("ArgEncoder", () => {
  const encoder = new ArgEncoder();

  it("encodes the values used in the minimal README example", () => {
    const args = encoder.encodeArgs([42, true, "hello"]);

    expect(args).toHaveLength(3);
    expect(args[0].switch()).toBe(xdr.ScValType.scvI32());
    expect(args[1].switch()).toBe(xdr.ScValType.scvBool());
    expect(args[2].switch()).toBe(xdr.ScValType.scvSymbol());
  });

  it("encodes a boolean", () => {
    expect(roundTrip(encoder.encode(true))).toBe(true);
    expect(roundTrip(encoder.encode(false))).toBe(false);
  });

  it("encodes null as void", () => {
    expect(roundTrip(encoder.encode(null))).toBe(null);
  });

  it("encodes a small integer as i32", () => {
    const val = encoder.encode(42);
    expect(val.switch()).toBe(xdr.ScValType.scvI32());
    expect(roundTrip(val)).toBe(42);
  });

  it("encodes a G... string as an Address", () => {
    const address = "GACP4WS6CA6GPH7NWEPY6AKRTNQSRAL7KB2SDYEKNN7YMMCYGKKI2HE4";
    const val = encoder.encode(address);
    expect(val.switch()).toBe(xdr.ScValType.scvAddress());
    expect(roundTrip(val)).toBe(address);
  });

  it("encodes a C... string as a contract Address", () => {
    const address = "CB5YCY5CYLNO3PTH3OXQKKT6XFXTSNIOYSC5B65XE4ZZE6MVIWGD2LNH";
    const val = encoder.encode(address);
    expect(val.switch()).toBe(xdr.ScValType.scvAddress());
    expect(roundTrip(val)).toBe(address);
  });

  it("encodes an M... string as a muxed Address, not scvString", () => {
    // tryEncodeAddress only recognized 56-char G.../C... strings — a 69-char
    // M... muxed address (real, decodable via Address.fromString, confirmed
    // live) fell through to scvString instead of scvAddress: the wrong XDR
    // type, which fails at the contract boundary with an opaque mismatch
    // error rather than a clear encoding one.
    const muxed =
      "MA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVAAAAAAAAAAAAAJLK";
    const val = encoder.encode(muxed);
    expect(val.switch()).toBe(xdr.ScValType.scvAddress());
    expect(roundTrip(val)).toBe(muxed);
  });

  it("encodes a numeric string as i128", () => {
    const val = encoder.encode("1000000");
    expect(val.switch()).toBe(xdr.ScValType.scvI128());
    expect(roundTrip(val)).toBe("1000000");
  });

  it("encodes a negative numeric string as i128", () => {
    const val = encoder.encode("-500");
    expect(roundTrip(val)).toBe("-500");
  });

  it("round-trips a numeric string larger than 64 bits", () => {
    const big = "99999999999999999999";
    const val = encoder.encode(big);
    expect(roundTrip(val)).toBe(big);
  });

  it("round-trips a digit string at exactly i128::MAX", () => {
    const max = "170141183460469231731687303715884105727";
    expect(roundTrip(encoder.encode(max))).toBe(max);
  });

  it("round-trips a digit string at exactly i128::MIN", () => {
    const min = "-170141183460469231731687303715884105728";
    expect(roundTrip(encoder.encode(min))).toBe(min);
  });

  it("throws a clear ArgEncoder error for a digit string above i128::MAX, not a raw XDR RangeError", () => {
    // Previously this fell straight through to bigIntToInt128Parts, which
    // let the underlying js-xdr library throw an opaque
    // "bigint value ... for i64 out of range [...]" RangeError instead of
    // a clear, branded error consistent with every other range check in
    // this file ($u32/$u64/$u128/$u256).
    const overMax = "170141183460469231731687303715884105728";
    expect(() => encoder.encode(overMax)).toThrow(/i128/);
  });

  it("throws a clear ArgEncoder error for a digit string below i128::MIN", () => {
    const underMin = "-170141183460469231731687303715884105729";
    expect(() => encoder.encode(underMin)).toThrow(/i128/);
  });

  it("rejects a malformed { $i128: ... } value with an error that names the hint", () => {
    // $i128 is not an escape-hatch hint (digit strings already infer i128), so
    // this object is treated as a map whose key "$i128" is not a valid Symbol.
    expect(() => encoder.encode({ $i128: "not-a-number" })).toThrow(/\$i128/);
  });

  it("encodes a short alphanumeric string as a Symbol", () => {
    const val = encoder.encode("transfer");
    expect(val.switch()).toBe(xdr.ScValType.scvSymbol());
    expect(roundTrip(val)).toBe("transfer");
  });

  it("encodes a string with spaces as scvString, not a Symbol", () => {
    const val = encoder.encode("hello world");
    expect(val.switch()).toBe(xdr.ScValType.scvString());
    expect(roundTrip(val)).toBe("hello world");
  });

  it("encodes an array as a Vec", () => {
    const val = encoder.encode([1, 2, 3]);
    expect(roundTrip(val)).toEqual([1, 2, 3]);
  });

  it("encodes a plain object as a Map", () => {
    const val = encoder.encode({ a: 1, b: 2 });
    expect(roundTrip(val)).toEqual({ a: 1, b: 2 });
  });

  describe("invalid map keys", () => {
    // encode() previously accepted any object key as a scvSymbol without
    // validating it, unlike string *values* (which already go through
    // SYMBOL_PATTERN via encodeString). The failure only surfaced much
    // later, deep inside toXDR(), with an opaque error unrelated to the
    // actual cause: "XDR Write Error: got 50 bytes, max allowed is 32" —
    // no mention of which key, or that it's even about a map key.

    it("throws a clear error for a key containing a space", () => {
      expect(() => encoder.encode({ "has spaces": 1 })).toThrow(/"has spaces"/);
    });

    it("throws a clear error for a key longer than 32 characters", () => {
      const longKey = "thisiswaytoolongtobeavalidsymbolgreaterthan32chars";
      expect(() => encoder.encode({ [longKey]: 1 })).toThrow(new RegExp(longKey));
    });

    it("throws a clear error for an empty string key", () => {
      expect(() => encoder.encode({ "": 1 })).toThrow(/key/i);
    });

    it("still accepts a valid Symbol key", () => {
      expect(() => encoder.encode({ valid_key123: 1 })).not.toThrow();
    });
  });

  describe("unsigned integer hints ($u32/$u64/$u128)", () => {
    it("encodes { $u32: n } as scvU32, not the default signed i32", () => {
      const val = encoder.encode({ $u32: 42 });
      expect(val.switch()).toBe(xdr.ScValType.scvU32());
      expect(roundTrip(val)).toBe(42);
    });

    it("encodes { $u32: n } up to u32::MAX, which would overflow i32", () => {
      const val = encoder.encode({ $u32: 4_294_967_295 });
      expect(roundTrip(val)).toBe(4_294_967_295);
    });

    it("rejects a negative $u32 value", () => {
      expect(() => encoder.encode({ $u32: -1 })).toThrow("ArgEncoder: $u32 value -1 is outside the u32 range");
    });

    it("rejects a $u32 value above u32::MAX", () => {
      expect(() => encoder.encode({ $u32: 4_294_967_296 })).toThrow(/u32/);
    });

    it("encodes { $u64: n } as scvU64 from a plain number", () => {
      const val = encoder.encode({ $u64: 1_000_000 });
      expect(val.switch()).toBe(xdr.ScValType.scvU64());
      expect(roundTrip(val)).toBe("1000000");
    });

    it("encodes { $u64: \"n\" } as scvU64 from a digit string, for values beyond safe-integer range", () => {
      const val = encoder.encode({ $u64: "18446744073709551615" }); // u64::MAX
      expect(roundTrip(val)).toBe("18446744073709551615");
    });

    it("rejects a negative $u64 value", () => {
      expect(() => encoder.encode({ $u64: "-1" })).toThrow("ArgEncoder: $u64 value -1 is not an integer");
    });

    it("rejects a $u64 value above u64::MAX", () => {
      expect(() => encoder.encode({ $u64: "18446744073709551616" })).toThrow(/u64/);
    });

    it("encodes { $u128: \"n\" } as scvU128 from a digit string", () => {
      const val = encoder.encode({ $u128: "340282366920938463463374607431768211455" }); // u128::MAX
      expect(val.switch()).toBe(xdr.ScValType.scvU128());
      expect(roundTrip(val)).toBe("340282366920938463463374607431768211455");
    });

    it("rejects a negative $u128 value", () => {
      expect(() => encoder.encode({ $u128: "-1" })).toThrow("ArgEncoder: $u128 value -1 is not an integer");
    });

    it("rejects a $u128 value above u128::MAX", () => {
      expect(() =>
        encoder.encode({ $u128: "340282366920938463463374607431768211456" })
      ).toThrow(/u128/);
    });

    it("encodes { $u256: \"n\" } as scvU256 from a digit string", () => {
      // u256::MAX = 2^256 - 1
      const val = encoder.encode({
        $u256: "115792089237316195423570985008687907853269984665640564039457584007913129639935",
      });
      expect(val.switch()).toBe(xdr.ScValType.scvU256());
      expect(roundTrip(val)).toBe(
        "115792089237316195423570985008687907853269984665640564039457584007913129639935"
      );
    });

    it("encodes { $u256: n } as scvU256 from a plain number", () => {
      const val = encoder.encode({ $u256: 1_000_000 });
      expect(val.switch()).toBe(xdr.ScValType.scvU256());
      expect(roundTrip(val)).toBe("1000000");
    });

    it("rejects a negative $u256 value", () => {
      expect(() => encoder.encode({ $u256: "-1" })).toThrow(/u256/);
    });

    it("rejects a $u256 value above u256::MAX", () => {
      expect(() =>
        encoder.encode({
          $u256: "115792089237316195423570985008687907853269984665640564039457584007913129639936",
        })
      ).toThrow(/u256/);
    });

    it("rejects a malformed $u256 string with a message naming the hint and the bad value", () => {
      expect(() => encoder.encode({ $u256: "not-a-number" })).toThrow(
        'ArgEncoder: $u256 value must be an integer or digit string, got "not-a-number"'
      );
    });

    it("does not hijack an ordinary map whose only key happens to not match a hint", () => {
      const val = encoder.encode({ amount: 5 });
      expect(val.switch()).toBe(xdr.ScValType.scvMap());
      expect(roundTrip(val)).toEqual({ amount: 5 });
    });

    it("does not hijack a map with a hint-like key alongside other keys", () => {
      const val = encoder.encode({ u32: 5, other: 1 });
      expect(val.switch()).toBe(xdr.ScValType.scvMap());
      expect(roundTrip(val)).toEqual({ u32: 5, other: 1 });
    });
  });

  it("encodeArgs maps encode over an array", () => {
    const vals = encoder.encodeArgs([
      "GACP4WS6CA6GPH7NWEPY6AKRTNQSRAL7KB2SDYEKNN7YMMCYGKKI2HE4",
      "1000000",
      true,
    ]);
    expect(vals).toHaveLength(3);
    expect(roundTrip(vals[1])).toBe("1000000");
  });

  it("encodeArgs returns an empty array for zero arguments", () => {
    expect(encoder.encodeArgs([])).toEqual([]);
  });

  it("throws on a non-integer number", () => {
    expect(() => encoder.encode(3.14)).toThrow();
  });

  it("throws on a number outside i32 range", () => {
    expect(() => encoder.encode(5_000_000_000)).toThrow();
  });

  it("throws on undefined", () => {
    expect(() => encoder.encode(undefined)).toThrow();
  });

  describe("optional arguments (Option<T>)", () => {
    // Soroban encodes Option::None as scvVoid and Some(x) as plain x, and
    // a call has fixed arity — an argument can't be omitted. null is the
    // explicit None; undefined is rejected rather than guessed at.
    const addr = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

    it("encodes an explicit null in an optional position as scvVoid (None), keeping the argument", () => {
      const args = encoder.encodeArgs([addr, null]);
      expect(args).toHaveLength(2);
      expect(args[1].switch()).toBe(xdr.ScValType.scvVoid());
    });

    it("encodes a present optional value as the bare value (Some(x) is x), not wrapped", () => {
      const args = encoder.encodeArgs([addr, { $u32: 7 }]);
      expect(args[1].switch()).toBe(xdr.ScValType.scvU32());
    });

    it("rejects an explicitly undefined argument instead of omitting it, so later arguments can't shift position", () => {
      expect(() => encoder.encodeArgs([addr, undefined, "1000"])).toThrow(
        "cannot encode value of type undefined"
      );
    });

    it("rejects undefined nested inside an array or object rather than encoding it as void", () => {
      expect(() => encoder.encode([1, undefined])).toThrow("type undefined");
      expect(() => encoder.encode({ a: undefined })).toThrow("type undefined");
    });

    it("treats null and undefined distinctly: null encodes, undefined throws", () => {
      expect(() => encoder.encode(null)).not.toThrow();
      expect(() => encoder.encode(undefined)).toThrow();
    });
  });

  describe("signed and time hints ($i64/$i256/$timepoint/$duration)", () => {
    // BindingGenerator types every one of these as `string`, and a digit
    // string infers scvI128 — so without a hint none of them is reachable.
    it("encodes { $i64: n } as scvI64, not the default i128", () => {
      const val = encoder.encode({ $i64: 1000 });
      expect(val.switch()).toBe(xdr.ScValType.scvI64());
      expect(roundTrip(val)).toBe("1000");
    });

    it("round-trips $i64 at exactly i64::MIN and i64::MAX", () => {
      expect(roundTrip(encoder.encode({ $i64: "-9223372036854775808" }))).toBe(
        "-9223372036854775808"
      );
      expect(roundTrip(encoder.encode({ $i64: "9223372036854775807" }))).toBe(
        "9223372036854775807"
      );
    });

    it("rejects an $i64 value outside the i64 range", () => {
      expect(() => encoder.encode({ $i64: "9223372036854775808" })).toThrow(/i64/);
      expect(() => encoder.encode({ $i64: "-9223372036854775809" })).toThrow(/i64/);
    });

    it("rejects a non-integer $i64 value with a message naming the hint", () => {
      expect(() => encoder.encode({ $i64: 1.5 })).toThrow("ArgEncoder: $i64 value 1.5 is not an integer");
    });

    it("encodes { $i256: n } as scvI256, including a negative value", () => {
      const val = encoder.encode({ $i256: "-1606938044258990275541962092341162602522202993782792835301383" });
      expect(val.switch()).toBe(xdr.ScValType.scvI256());
      expect(roundTrip(val)).toBe("-1606938044258990275541962092341162602522202993782792835301383");
    });

    it("round-trips $i256 at exactly i256::MIN and i256::MAX", () => {
      const max = (2n ** 255n - 1n).toString();
      const min = (-(2n ** 255n)).toString();
      expect(roundTrip(encoder.encode({ $i256: max }))).toBe(max);
      expect(roundTrip(encoder.encode({ $i256: min }))).toBe(min);
    });

    it("rejects an $i256 value outside the i256 range", () => {
      expect(() => encoder.encode({ $i256: (2n ** 255n).toString() })).toThrow(/i256/);
    });

    it("rejects a malformed $i256 string with a message naming the hint and the bad value", () => {
      expect(() => encoder.encode({ $i256: "12abc" })).toThrow(
        'ArgEncoder: $i256 value must be an integer or digit string, got "12abc"'
      );
    });

    it("encodes { $timepoint: n } as scvTimepoint, not a bare integer", () => {
      const val = encoder.encode({ $timepoint: 1_760_000_000 });
      expect(val.switch()).toBe(xdr.ScValType.scvTimepoint());
      expect(roundTrip(val)).toBe("1760000000");
    });

    it("encodes { $duration: n } as scvDuration", () => {
      const val = encoder.encode({ $duration: 86_400 });
      expect(val.switch()).toBe(xdr.ScValType.scvDuration());
      expect(roundTrip(val)).toBe("86400");
    });

    it("round-trips a literal zero $timepoint", () => {
      const val = encoder.encode({ $timepoint: 0 });
      expect(val.switch()).toBe(xdr.ScValType.scvTimepoint());
      expect(roundTrip(val)).toBe("0");
    });

    it("round-trips a literal zero $duration", () => {
      const val = encoder.encode({ $duration: 0 });
      expect(val.switch()).toBe(xdr.ScValType.scvDuration());
      expect(roundTrip(val)).toBe("0");
    });

    it("rejects a non-integer $duration value with a message naming the hint", () => {
      expect(() => encoder.encode({ $duration: 1.5 })).toThrow("ArgEncoder: $duration value 1.5 is not an integer");
    });

    it("rejects a negative $timepoint or $duration, which are u64-based", () => {
      expect(() => encoder.encode({ $timepoint: -1 })).toThrow(/timepoint/);
      expect(() => encoder.encode({ $duration: -1 })).toThrow(/duration/);
    });

    it("rejects a $timepoint above u64::MAX", () => {
      expect(() => encoder.encode({ $timepoint: "18446744073709551616" })).toThrow(/timepoint/);
    });

    it("rejects a malformed $timepoint string with a message naming the hint and the bad value", () => {
      expect(() => encoder.encode({ $timepoint: "yesterday" })).toThrow(
        'ArgEncoder: $timepoint value must be an integer or digit string, got "yesterday"'
      );
    });

    // Dedicated minimum-boundary tests (issue #48): each signed width's
    // exact most-negative representable value is encoded through its own
    // path and decoded back to the identical string, where the two's-
    // complement part-splitting in the i64/i128/i256 encoders is most
    // likely to break. i128 has no hint of its own — a digit string already
    // infers i128 — so its boundary goes through inference.
    it("round-trips exactly i64::MIN through the $i64 hint as its own dedicated boundary", () => {
      const min = (-(2n ** 63n)).toString(); // -9223372036854775808
      const val = encoder.encode({ $i64: min });
      expect(val.switch()).toBe(xdr.ScValType.scvI64());
      expect(roundTrip(val)).toBe(min);
    });

    it("round-trips exactly i128::MIN through the inference path, since no $i128 hint exists", () => {
      const min = (-(2n ** 127n)).toString();
      const val = encoder.encode(min);
      expect(val.switch()).toBe(xdr.ScValType.scvI128());
      expect(roundTrip(val)).toBe(min);
    });

    it("round-trips exactly i256::MIN through the $i256 hint as its own dedicated boundary", () => {
      const min = (-(2n ** 255n)).toString();
      const val = encoder.encode({ $i256: min });
      expect(val.switch()).toBe(xdr.ScValType.scvI256());
      expect(roundTrip(val)).toBe(min);
    });
  });

  describe("forcing scvString over the default Symbol/String inference", () => {
    // encodeString checks the Symbol pattern before falling back to
    // scvString, so any short [A-Za-z0-9_] value — exactly the shape a
    // real user types for something like a proposal description —
    // infers as scvSymbol even when the target parameter is a String.
    // Confirmed live against dao-voting.propose(description: String, ...):
    // "upgrade_treasury" traps with UnreachableCodeReached unwrapped.
    it("encodes a short alphanumeric value as scvString via the $string hint, not scvSymbol", () => {
      const val = encoder.encode({ $string: "upgrade_treasury" });
      expect(val.switch()).toBe(xdr.ScValType.scvString());
      expect(roundTrip(val)).toBe("upgrade_treasury");
    });

    it("encodes a digit string as scvString via the hint, not scvI128", () => {
      const val = encoder.encode({ $string: "12345" });
      expect(val.switch()).toBe(xdr.ScValType.scvString());
      expect(roundTrip(val)).toBe("12345");
    });

    it("encodes an empty string as scvString via the hint", () => {
      const val = encoder.encode({ $string: "" });
      expect(val.switch()).toBe(xdr.ScValType.scvString());
      expect(roundTrip(val)).toBe("");
    });

    // XDR prefixes a string with its length in bytes, not characters, so a
    // multi-byte value is where a character count would truncate the payload.
    it.each([
      ["accented characters (2 bytes each)", "café crème", 12],
      ["CJK characters (3 bytes each)", "日本語", 9],
      ["an emoji (4 bytes, a surrogate pair in JS)", "🚀", 4],
      ["a mix of 1- to 4-byte characters", "a é 日 🚀", 13],
    ])("round-trips %s via the $string hint", (_label, text, byteLength) => {
      const val = encoder.encode({ $string: text });
      expect(val.switch()).toBe(xdr.ScValType.scvString());
      expect(val.str()).toHaveLength(byteLength);
      expect(roundTrip(val)).toBe(text);
    });

    it("rejects a non-string $string value", () => {
      expect(() => encoder.encode({ $string: 5 })).toThrow(/\$string/);
    });

    it("rejects a null $string value with a message that shows what was passed", () => {
      expect(() => encoder.encode({ $string: null })).toThrow(
        "ArgEncoder: $string value must be a string, got null"
      );
    });
  });

  describe("bytes", () => {
    it("encodes a Uint8Array as scvBytes, not a map of index to byte", () => {
      const val = encoder.encode(new Uint8Array([1, 2, 3]));
      expect(val.switch()).toBe(xdr.ScValType.scvBytes());
      expect(roundTrip(val)).toBe("010203");
    });

    it("encodes a Buffer as scvBytes", () => {
      const val = encoder.encode(Buffer.from([0xde, 0xad, 0xbe, 0xef]));
      expect(val.switch()).toBe(xdr.ScValType.scvBytes());
      expect(roundTrip(val)).toBe("deadbeef");
    });

    it("encodes an empty Uint8Array as empty scvBytes", () => {
      const val = encoder.encode(new Uint8Array([]));
      expect(val.switch()).toBe(xdr.ScValType.scvBytes());
      expect(roundTrip(val)).toBe("");
    });

    it("encodes { $bytes: hex } as scvBytes", () => {
      const val = encoder.encode({ $bytes: "deadbeef" });
      expect(val.switch()).toBe(xdr.ScValType.scvBytes());
      expect(roundTrip(val)).toBe("deadbeef");
    });

    it("round-trips what the decoder emits for a BytesN<32>, which a binding types as string", () => {
      const hash = "ab".repeat(32);
      const val = encoder.encode({ $bytes: hash });
      expect(val.switch()).toBe(xdr.ScValType.scvBytes());
      expect(roundTrip(val)).toBe(hash);
    });

    it("accepts a 0x-prefixed hex string", () => {
      expect(roundTrip(encoder.encode({ $bytes: "0xdeadbeef" }))).toBe("deadbeef");
    });

    it("accepts uppercase hex", () => {
      expect(roundTrip(encoder.encode({ $bytes: "DEADBEEF" }))).toBe("deadbeef");
    });

    it("encodes { $bytes: [] } from a byte array", () => {
      expect(roundTrip(encoder.encode({ $bytes: [1, 2, 3] }))).toBe("010203");
    });

    it.each([
      ["byte array", []],
      ["hex string", ""],
    ])("encodes an empty $bytes %s as empty scvBytes, not void", (_label, empty) => {
      const val = encoder.encode({ $bytes: empty });
      expect(val.switch()).toBe(xdr.ScValType.scvBytes());
      expect(val.bytes()).toHaveLength(0);
      expect(roundTrip(val)).toBe("");
    });

    it("rejects an odd-length hex string rather than silently dropping a nibble", () => {
      expect(() => encoder.encode({ $bytes: "abc" })).toThrow(/bytes/);
    });

    it("rejects a non-hex $bytes string", () => {
      expect(() => encoder.encode({ $bytes: "nothex!" })).toThrow(/bytes/);
    });

    it("rejects a byte array value outside 0-255", () => {
      expect(() => encoder.encode({ $bytes: [256] })).toThrow(/bytes/);
    });

    it("rejects a $bytes value that is neither a hex string nor a byte array", () => {
      expect(() => encoder.encode({ $bytes: 123 })).toThrow(
        "ArgEncoder: $bytes value must be a hex string or an array of bytes, got 123"
      );
    });
  });
});

describe("ArgEncoder.encodeArgs argument order", () => {
  it("keeps differently-typed arguments in input order", () => {
    const address = "GACP4WS6CA6GPH7NWEPY6AKRTNQSRAL7KB2SDYEKNN7YMMCYGKKI2HE4";
    const args = new ArgEncoder().encodeArgs([
      address,
      "1000000",
      true,
      { $u32: 3 },
      "transfer",
      { $string: "note" },
      { $bytes: "deadbeef" },
      7,
    ]);

    expect(args.map((arg) => arg.switch().name)).toEqual([
      "scvAddress",
      "scvI128",
      "scvBool",
      "scvU32",
      "scvSymbol",
      "scvString",
      "scvBytes",
      "scvI32",
    ]);
    expect(args.map(roundTrip)).toEqual([
      address,
      "1000000",
      true,
      3,
      "transfer",
      "note",
      "deadbeef",
      7,
    ]);
  });
});
