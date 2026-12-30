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

async function git(...args: string[]): Promise<{ ok: boolean; out: string }> {
  const proc = Bun.spawn(["git", ...args], { stdout: "pipe", stderr: "pipe" });
  const out = await new Response(proc.stdout).text();
  return { ok: (await proc.exited) === 0, out: out.trim() };
}

async function main(): Promise<void> {
  const target = process.argv[2] ?? "HEAD";
  const tag = await git(
    "describe",
    "--tags",
    "--abbrev=0",
    "--match",
    "v[0-9]*.[0-9]*.[0-9]*",
    target,
  );
  const last = tag.ok ? tag.out : "v0.0.0";
  const range = tag.ok ? `${last}..${target}` : target;
  const log = await git("log", range, "--format=%s%x1f%b%x1e");
  if (!log.ok) throw new Error("git log failed");
  const commits = log.out
    .split("\x1e")
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const [subject = "", body = ""] = entry.split("\x1f");
      return { subject, body };
    });
  const version = nextVersion(last, commits);
  console.log(version ? `Next release: v${version} (after ${last})` : `No release since ${last}`);
  const output = process.env["GITHUB_OUTPUT"];
  if (version && output) {
    await Bun.write(
      output,
      `${await Bun.file(output)
        .text()
        .catch(() => "")}version=${version}\n`,
    );
  }
}

if (import.meta.main) await main();
