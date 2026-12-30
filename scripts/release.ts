/**
 * Works out the next release from the commits since the last `v*` tag, using the
 * conventional commit prefixes this repository already follows. The release workflow runs it
 * after CI passes on main; it prints `version=X.Y.Z` to GITHUB_OUTPUT, or nothing when no commit
 * calls for a release.
 */

export type Bump = "major" | "minor" | "patch";

export interface Commit {
  readonly subject: string;
  readonly body: string;
}

const HEADER = /^(\w+)(?:\([^)]*\))?(!)?:/;

/** The bump one commit asks for: feat is minor, fix and perf are patch, others none. */
export function bumpOf(commit: Commit): Bump | undefined {
  const match = HEADER.exec(commit.subject);
  if (!match) return undefined;
  if (match[2] === "!" || /^BREAKING[ -]CHANGE:/m.test(commit.body)) return "major";
  if (match[1] === "feat") return "minor";
  if (match[1] === "fix" || match[1] === "perf") return "patch";
  return undefined;
}

const ORDER: Bump[] = ["patch", "minor", "major"];

/** The next version, or undefined when nothing calls for a release. Before 1.0, breaking is minor. */
export function nextVersion(last: string, commits: readonly Commit[]): string | undefined {
  const parts = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(last);
  if (!parts) throw new Error(`Not a version: ${last}`);
  let [major, minor, patch] = [Number(parts[1]), Number(parts[2]), Number(parts[3])];
  let bump: Bump | undefined;
  for (const commit of commits) {
    const wanted = bumpOf(commit);
    if (wanted && (!bump || ORDER.indexOf(wanted) > ORDER.indexOf(bump))) bump = wanted;
  }
  if (!bump) return undefined;
  if (bump === "major" && major === 0) bump = "minor";
  if (bump === "major") [major, minor, patch] = [major + 1, 0, 0];
  else if (bump === "minor") [minor, patch] = [minor + 1, 0];
  else patch += 1;
  return `${major}.${minor}.${patch}`;
}

async function git(...args: string[]): Promise<{ ok: boolean; out: string; err: string }> {
  const proc = Bun.spawn(["git", ...args], { stdout: "pipe", stderr: "pipe" });
  const [out, err] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  return { ok: (await proc.exited) === 0, out: out.trim(), err: err.trim() };
}

async function run(...args: string[]): Promise<string> {
  const result = await git(...args);
  if (!result.ok) throw new Error(`git ${args[0]} failed: ${result.err}`);
  return result.out;
}

const STRICT = /^v\d+\.\d+\.\d+$/;

/** The nearest strict `vX.Y.Z` tag reachable from the target, or undefined when there is none. */
async function lastTag(target: string): Promise<string | undefined> {
  const tags = (await run("tag", "--merged", target, "--sort=-v:refname", "--list", "v*"))
    .split("\n")
    .filter((tag) => STRICT.test(tag));
  return tags[0];
}

async function main(): Promise<void> {
  const target = process.argv[2] ?? "HEAD";
  // Only release the tip of main: an older commit whose CI finished late must not be tagged.
  const tip = process.env["RELEASE_BRANCH_TIP"];
  if (tip && (await run("rev-parse", target)) !== (await run("rev-parse", tip))) {
    console.log(`${target} is no longer the tip of main; skipping`);
    return;
  }
  const newer = (await run("tag", "--contains", target, "--list", "v*"))
    .split("\n")
    .filter(Boolean);
  if (newer.length > 0) {
    console.log(`${target} is already released as ${newer.join(", ")}; skipping`);
    return;
  }
  const last = await lastTag(target);
  if (!last && (await run("tag", "--list", "v*"))) {
    throw new Error("Version tags exist but none is reachable from the target; refusing to guess");
  }
  const base = last ?? "v0.0.0";
  const log = await run("log", last ? `${last}..${target}` : target, "--format=%s%x1f%b%x1e");
  const commits = log
    .split("\x1e")
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const [subject = "", body = ""] = entry.split("\x1f");
      return { subject, body };
    });
  const version = nextVersion(base, commits);
  console.log(version ? `Next release: v${version} (after ${base})` : `No release since ${base}`);
  const output = process.env["GITHUB_OUTPUT"];
  if (version && output) {
    const previous = await Bun.file(output)
      .text()
      .catch(() => "");
    await Bun.write(output, `${previous}version=${version}\n`);
  }
}

if (import.meta.main) await main();
