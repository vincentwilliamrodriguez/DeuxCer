import crypto from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  buildSessionCookieHeader,
  decryptSecret,
  encryptSecret,
  generatePkcePair,
  hashGoogleSub,
  hashSessionToken,
  parseCookieHeader,
} from "../../server/src/auth/crypto.js";
import {
  extractDateFromFilename,
  selectNewestCsvCandidate,
} from "../../server/src/ingestion/csvFilenameUtils.js";

describe("auth/crypto & csvFilenameUtils unit tests", () => {
  const keyA = crypto.randomBytes(32);
  const keyB = crypto.randomBytes(32);

  it("encrypts and decrypts secrets with AES-256-GCM using unique IVs", () => {
    const secret = "1//0gRefreshTokenExample-secret-value";
    const enc1 = encryptSecret(secret, keyA);
    const enc2 = encryptSecret(secret, keyA);

    expect(enc1).toMatch(/^v1:/);
    expect(enc1).not.toBe(enc2);
    expect(enc1).not.toContain(secret);
    expect(decryptSecret(enc1, keyA)).toBe(secret);
    expect(decryptSecret(enc2, keyA)).toBe(secret);
  });

  it("rejects tampered ciphertext, wrong key, and malformed envelopes", () => {
    const enc = encryptSecret("sensitive-token", keyA);
    expect(() => decryptSecret(enc, keyB)).toThrow();

    const parts = enc.split(":");
    const ctBuf = Buffer.from(parts[3], "base64url");
    ctBuf[0] ^= 0xff;
    const tamperedCt = [parts[0], parts[1], parts[2], ctBuf.toString("base64url")].join(":");
    expect(() => decryptSecret(tamperedCt, keyA)).toThrow();

    const tagBuf = Buffer.from(parts[2], "base64url");
    tagBuf[0] ^= 0xff;
    const tamperedTag = [parts[0], parts[1], tagBuf.toString("base64url"), parts[3]].join(":");
    expect(() => decryptSecret(tamperedTag, keyA)).toThrow();

    expect(() => decryptSecret("v2:bad:bad:bad", keyA)).toThrow();
    expect(() => decryptSecret("not-even-close", keyA)).toThrow();
  });

  it("generates RFC 7636 PKCE S256 verifier/challenge pairs", () => {
    const { codeVerifier, codeChallenge } = generatePkcePair();
    expect(codeVerifier.length).toBeGreaterThanOrEqual(43);
    expect(codeVerifier.length).toBeLessThanOrEqual(128);
    const expectedChallenge = crypto
      .createHash("sha256")
      .update(codeVerifier, "ascii")
      .digest("base64url");
    expect(codeChallenge).toBe(expectedChallenge);
  });

  it("hashes session tokens and Google sub deterministically without leaking raw values", () => {
    const raw = "raw-session-token-123";
    const h1 = hashSessionToken(raw);
    const h2 = hashSessionToken(raw);
    expect(h1).toBe(h2);
    expect(h1).toHaveLength(64);
    expect(h1).not.toContain(raw);

    const subHash = hashGoogleSub("109876543210987654321");
    expect(subHash).toMatch(/^[0-9a-f]{32}$/);
    expect(subHash).not.toContain("109876543210987654321");
  });

  it("parses Cookie headers and formats secure HttpOnly SameSite=Lax cookies", () => {
    const parsed = parseCookieHeader(
      "foo=bar; deuxcer_session=abc%3D123; empty=; other=hello%20world",
    );
    expect(parsed).toEqual({
      foo: "bar",
      deuxcer_session: "abc=123",
      empty: "",
      other: "hello world",
    });

    const secureCookie = buildSessionCookieHeader("deuxcer_session", "tok_123", {
      maxAgeSeconds: 3600,
      secure: true,
    });
    expect(secureCookie).toContain("deuxcer_session=tok_123");
    expect(secureCookie).toContain("HttpOnly");
    expect(secureCookie).toContain("SameSite=Lax");
    expect(secureCookie).toContain("Secure");
    expect(secureCookie).toContain("Max-Age=3600");

    const httpCookie = buildSessionCookieHeader("deuxcer_session", "tok_123", {
      maxAgeSeconds: 0,
      secure: false,
    });
    expect(httpCookie).not.toContain("Secure");
    expect(httpCookie).toContain("Max-Age=0");
  });

  it("extracts YYYY-MM-DD dates from CSV filenames and picks the newest candidate", () => {
    expect(extractDateFromFilename("daylio_export_2026_12_21.csv")).toBe(
      "2026-12-21",
    );
    expect(extractDateFromFilename("backup-2025-02-29.csv")).toBeNull(); // invalid leap date
    expect(extractDateFromFilename("notes.csv")).toBeNull();

    const newest = selectNewestCsvCandidate([
      { filename: "daylio_export_2026_01_05.csv", detectedDate: "2026-01-05", mtimeMs: 9999 },
      { filename: "daylio_export_2026_12_21.csv", detectedDate: "2026-12-21", mtimeMs: 100 },
      { filename: "undated.csv", detectedDate: null, mtimeMs: 99999 },
    ]);
    expect(newest?.filename).toBe("daylio_export_2026_12_21.csv");
  });
});
