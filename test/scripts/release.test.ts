import { describe, expect, test } from "bun:test";
import { bumpOf, nextVersion } from "../../scripts/release";

const c = (subject: string, body = "") => ({ subject, body });

describe("bumpOf", () => {
  test("reads the conventional prefixes", () => {
    expect(bumpOf(c("feat: x"))).toBe("minor");
    expect(bumpOf(c("feat(mcp): x"))).toBe("minor");
    expect(bumpOf(c("fix: x"))).toBe("patch");
    expect(bumpOf(c("perf: x"))).toBe("patch");
    expect(bumpOf(c("docs: x"))).toBeUndefined();
    expect(bumpOf(c("chore(deps): x"))).toBeUndefined();
    expect(bumpOf(c("Merge branch main"))).toBeUndefined();
    expect(bumpOf(c("refactor!: x"))).toBe("major");
    expect(bumpOf(c("fix: x", "BREAKING CHANGE: y"))).toBe("major");
  });
});

describe("nextVersion", () => {
  test("takes the largest bump", () => {
    expect(nextVersion("v0.2.0", [c("fix: a"), c("feat: b"), c("docs: c")])).toBe("0.3.0");
    expect(nextVersion("0.3.0", [c("fix: a")])).toBe("0.3.1");
    expect(nextVersion("v1.2.3", [c("feat!: a")])).toBe("2.0.0");
  });

  test("keeps breaking changes to a minor bump before 1.0", () => {
    expect(nextVersion("v0.3.1", [c("feat!: a")])).toBe("0.4.0");
  });

  test("returns nothing when no commit calls for a release", () => {
    expect(nextVersion("v0.3.0", [c("docs: a"), c("ci: b")])).toBeUndefined();
    expect(nextVersion("v0.3.0", [])).toBeUndefined();
  });

  test("rejects a tag that is not a version", () => {
    expect(() => nextVersion("latest", [c("fix: a")])).toThrow("Not a version");
  });
});
