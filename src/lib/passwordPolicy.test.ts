import { describe, expect, it } from "vitest";
import { checkPassword, MIN_PASSWORD_LENGTH, suggestPassword } from "./passwordPolicy";

describe("password policy", () => {
  it("rejects anything under the minimum length", () => {
    // Signup used to be gated on `!password` alone, so "a" was a valid account password.
    expect(checkPassword("a").acceptable).toBe(false);
    expect(checkPassword("x".repeat(MIN_PASSWORD_LENGTH - 1)).acceptable).toBe(false);
  });

  it("says nothing at all for an empty field", () => {
    const v = checkPassword("");
    expect(v.acceptable).toBe(false);
    expect(v.message).toBeNull();
  });

  it("accepts a long passphrase", () => {
    const v = checkPassword("correct horse battery staple");
    expect(v.acceptable).toBe(true);
    expect(v.strength).toBe("strong");
  });

  it("rejects a long-but-common password", () => {
    // Length alone is not the property that matters: `password123456` clears 12 characters
    // and falls to the first list an offline cracker tries.
    expect(checkPassword("password123456").acceptable).toBe(false);
    expect(checkPassword("iloveyouiloveyou").acceptable).toBe(false);
  });

  it("rejects a long-but-repetitive password", () => {
    expect(checkPassword("aaaaaaaaaaaaaaaa").acceptable).toBe(false);
    expect(checkPassword("abcabcabcabcabc").acceptable).toBe(false);
  });

  it("rejects a password built from the email address", () => {
    expect(checkPassword("mathias-streander-1", "mathias@example.com").acceptable).toBe(false);
    // ...and doesn't over-trigger on a short local part
    expect(checkPassword("a-fine-long-passphrase", "me@example.com").acceptable).toBe(true);
  });

  it("grades strength without blocking anything acceptable", () => {
    // Was "greenhousely": one word on its own. That falls even faster than a word with a
    // year behind it, which is refused now, so the example became two words.
    const fair = checkPassword("green housely");
    expect(fair.acceptable).toBe(true);
    expect(fair.strength).toBe("fair");
    expect(fair.message).not.toBeNull(); // encouragement, not a gate
    expect(checkPassword("Zqx7vt-plum2").strength).toBe("good");
    expect(checkPassword("Zqx7vt-plum2-nectarine!").strength).toBe("strong");
  });

  it("a phrase typed without spaces is told about the spaces", () => {
    expect(checkPassword("greentablelamp").message).toMatch(/spaces between/);
    expect(checkPassword("green table lamp").acceptable).toBe(true);
    expect(checkPassword("Liverpool2024").message).not.toMatch(/spaces/);
  });

  it("refuses one word with a few digits or signs, at any length", () => {
    for (const pw of [
      "Liverpool2024",
      "Summer2026!!",
      "Barcelona1899",
      "ilovemycat12",
      "2024Liverpool",
      "!!Christopher99",
      "Liverpool 2024",
      "Liverpool-2024",
      "LIVERPOOL2024",
      "L1verp00l2024", // look-alike digits don't make it another word
      "Liverp@@l2024",
      "Anna01012001!",
      "Internationally2024!",
      "Liverpool2024!!!!!!!!!!!!!!!!", // repeating one sign adds nothing
      "Massachusetts", // no digits at all is weaker still
      "839201746623", // and so is a number, such as a phone number
    ]) {
      const v = checkPassword(pw);
      expect(v.acceptable, pw).toBe(false);
      expect(v.message, pw).toMatch(/word/i);
    }
  });

  it("still accepts several words and random passwords", () => {
    for (const pw of [
      "green table orchid",
      "Green-Table-Orchid-7",
      "correcthorsebatterystaple",
      "CorrectHorseBattery1",
      "kT4s7Qe0aZ1p", // what a password manager makes
      "xK9#mP2$vL5n",
      "vJ8kq2Lw0zRt",
    ]) {
      expect(checkPassword(pw).acceptable, pw).toBe(true);
    }
  });

  it("does not call two words and a year good", () => {
    expect(checkPassword("Liverpool Anfield 2024").strength).toBe("fair");
    expect(checkPassword("GreenTable1985").strength).toBe("fair");
  });
});

describe("suggested password", () => {
  it("always passes our own check, and is strong", () => {
    for (let i = 0; i < 3000; i++) {
      const v = checkPassword(suggestPassword(), "someone@example.com");
      expect(v.acceptable).toBe(true);
      expect(v.strength).toBe("strong");
    }
  });

  it("holds at least 80 bits, spread evenly over its characters", () => {
    const seen = new Map<string, number>();
    const n = 4000;
    let perPassword = 0;
    for (let i = 0; i < n; i++) {
      const chars = suggestPassword().replace(/-/g, "");
      perPassword = chars.length;
      for (const c of chars) seen.set(c, (seen.get(c) ?? 0) + 1);
    }
    expect(perPassword * Math.log2(seen.size)).toBeGreaterThanOrEqual(80);
    const expected = (n * perPassword) / seen.size;
    for (const count of seen.values()) expect(Math.abs(count - expected) / expected).toBeLessThan(0.15);
  });

  it("never repeats and uses no characters that look alike", () => {
    const made = new Set(Array.from({ length: 500 }, suggestPassword));
    expect(made.size).toBe(500);
    for (const pw of made) expect(pw).toMatch(/^[a-km-np-z2-9]+(-[a-km-np-z2-9]+)+$/);
  });
});
