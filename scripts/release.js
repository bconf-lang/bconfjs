/* oxlint-disable no-console -- This script reports to the terminal. */

// Pushes a release/vX.Y.Z branch that bumps the version in package.json, then
// links to the page that opens its PR. With --pr it opens the PR itself, which
// needs the GitHub CLI. Merging that PR is what publishes (see
// .github/workflows/publish.yml).
import { execFileSync } from "node:child_process";

const REPOSITORY = "https://github.com/bconf-lang/bconfjs";

/**
 * Run a command and return its output. A failure throws with stderr shown.
 *
 * @param {string} command
 * @param {...string} args
 * @returns {string}
 */
function run(command, ...args) {
    return execFileSync(command, args, {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "inherit"],
    }).trim();
}

/**
 * @param {string} message
 * @returns {never}
 */
function fail(message) {
    console.error(`[release] ${message}`);
    process.exit(1);
}

const [level = "", flag, ...rest] = process.argv.slice(2);
const openPr = flag === "--pr";
if (
    !["patch", "minor", "major"].includes(level) ||
    (flag !== undefined && !openPr) ||
    rest.length > 0
) {
    fail("usage: pnpm release <patch|minor|major> [--pr]");
}

// Check everything up front, so a failure leaves nothing half done.
if (openPr) {
    try {
        run("gh", "auth", "status");
    } catch {
        fail("--pr needs the GitHub CLI installed and signed in; leave it out to use the browser.");
    }
}
if (run("git", "branch", "--show-current") !== "main") {
    fail("switch to main first.");
}
if (run("git", "status", "--porcelain")) {
    fail("commit or stash your changes first.");
}
run("git", "fetch", "--quiet", "--tags", "origin", "main");
if (run("git", "rev-parse", "HEAD") !== run("git", "rev-parse", "origin/main")) {
    fail("main does not match origin/main; pull first.");
}

const [{ currentVersion, newVersion }] =
    /** @type {[{ currentVersion: string; newVersion: string }]} */ (
        JSON.parse(run("pnpm", "version", level, "--no-git-tag-version", "--dry-run", "--json"))
    );
const current = `v${currentVersion}`;
if (!run("git", "tag", "--list", current)) {
    fail(`${current} is not released yet; check the Publish workflow before starting another.`);
}
const changes = run("git", "log", "--reverse", "--format=- %s", `${current}..HEAD`);
if (!changes) {
    fail(`nothing has changed since ${current}.`);
}

// GitHub fills in the PR title and description from a branch's only commit.
const branch = `release/v${newVersion}`;
const title = `Release v${newVersion}`;
const body = `Changes since ${current}:\n\n${changes}`;

run("git", "switch", "--quiet", "--create", branch);
run("pnpm", "version", newVersion, "--no-git-tag-version");
run("git", "commit", "--quiet", "--message", title, "--message", body, "package.json");
run("git", "push", "--quiet", "--set-upstream", "origin", branch);

if (openPr) {
    const target = ["--base", "main", "--head", branch];
    console.log(run("gh", "pr", "create", ...target, "--title", title, "--body", body));
} else {
    console.log(`[release] Open the PR: ${REPOSITORY}/compare/main...${branch}?expand=1`);
}
run("git", "switch", "--quiet", "main");
