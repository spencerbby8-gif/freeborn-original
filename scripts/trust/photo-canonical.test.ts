import assert from "node:assert/strict";
import { test } from "node:test";
import { canonicalPhotoUrls, PUBLIC_PHOTO_PREFIX as PUBLIC } from "../../src/lib/photo-canonical";

const SIGN = "/storage/v1/object/sign/profile-photos/";
const HOST = "https://x.supabase.co";

test("signed URLs return to the canonical form", () => {
  const body = JSON.stringify({ a: `${HOST}${SIGN}u/one.jpg?token=aaa.bbb&x=1`, b: [`${HOST}${SIGN}u/two%20b.jpg?token=c`], c: "plain" });
  assert.deepEqual(JSON.parse(canonicalPhotoUrls(body)), { a: `${HOST}${PUBLIC}u/one.jpg`, b: [`${HOST}${PUBLIC}u/two b.jpg`], c: "plain" });
});

test("strings without a token or a path are untouched", () => {
  for (const s of [`${SIGN}u/a.jpg`, `${SIGN}?token=1`, `${SIGN}u/a.jpg?other=1`, "", "hello"]) {
    const body = JSON.stringify({ s });
    assert.equal(canonicalPhotoUrls(body), body);
  }
});

test("a malformed escape does not throw and the token is still dropped", () => {
  const body = JSON.stringify({ u: `${SIGN}%E0?token=secret` });
  assert.deepEqual(JSON.parse(canonicalPhotoUrls(body)), { u: `${PUBLIC}%E0` });
});

test("an encoded quote cannot break out of the JSON string", () => {
  const body = JSON.stringify({ u: `${SIGN}a%22,%22admin%22:true,%22b%22:%22?token=x` });
  assert.deepEqual(Object.keys(JSON.parse(canonicalPhotoUrls(body))), ["u"]);
});

test("repeated prefixes are scanned in linear time", () => {
  // 4 MB: the previous regular expression needed minutes for this input.
  const hostile = `${SIGN}!`.repeat(100_000);
  const started = performance.now();
  assert.equal(canonicalPhotoUrls(hostile), hostile);
  assert.ok(performance.now() - started < 1_000);
});
