import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const workflow = readFileSync(
  resolve(import.meta.dir, "../..", ".github/workflows/ci.yml"),
  "utf8"
);

const jobBlock = (name: string): string => {
  const lines = workflow.split("\n");
  const start = lines.findIndex((line) => line === `  ${name}:`);
  if (start === -1) return "";
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => /^\S|^ {2}\S/.test(line));
  return (end === -1 ? rest : rest.slice(0, end)).join("\n");
};

const deployJob = jobBlock("deploy");
const deploySteps = deployJob.split(/\n\s+- /).slice(1);

describe("CI workflow auto-deploy", () => {
  test("deploy job runs after verify on pushes to main only", () => {
    expect(workflow).toMatch(/^ {2}deploy:\s*$/m);
    expect(deployJob).toMatch(/^\s+needs:\s*verify\s*$/m);
    expect(deployJob).toMatch(
      /^\s+if:\s*github\.event_name == 'push' && github\.ref == 'refs\/heads\/main'\s*$/m
    );
  });

  test("deploy job uses the production environment, a 15-minute timeout, and read-only permissions", () => {
    expect(deployJob).toMatch(/^\s+name:\s*Deploy to Cloudflare\s*$/m);
    expect(deployJob).toMatch(/^\s+environment:\s*production\s*$/m);
    expect(deployJob).toMatch(/^\s+timeout-minutes:\s*15\s*$/m);
    expect(workflow).toMatch(/^permissions:\n {2}contents: read$/m);
  });

  test("deploys never cancel in progress, while pull request runs still do", () => {
    expect(workflow).toMatch(
      /^concurrency:\n {2}group: .+\n {2}cancel-in-progress: \$\{\{ github\.event_name == 'pull_request' \}\}$/m
    );
    expect(deployJob).toMatch(
      /^\s+concurrency:\n\s+group:\s*deploy-production\s*\n\s+cancel-in-progress:\s*false\s*$/m
    );
  });

  test("deploy uses Cloudflare credentials from GitHub secrets", () => {
    expect(deployJob).toMatch(
      /^\s+CLOUDFLARE_API_TOKEN:\s*\$\{\{\s*secrets\.CLOUDFLARE_API_TOKEN\s*\}\}\s*$/m
    );
    expect(deployJob).toMatch(
      /^\s+CLOUDFLARE_ACCOUNT_ID:\s*\$\{\{\s*secrets\.CLOUDFLARE_ACCOUNT_ID\s*\}\}\s*$/m
    );
  });

  test("deploy skips with a warning when the Cloudflare secrets are missing", () => {
    const guard = deploySteps[0] ?? "";
    expect(guard).toContain("Check Cloudflare credentials");
    expect(guard).toMatch(/^\s+id:\s*credentials\s*$/m);
    expect(guard).toContain("CLOUDFLARE_API_TOKEN");
    expect(guard).toContain("-z");
    expect(guard).toContain("::warning::");
    expect(guard).toMatch(/auto-deploy.*skipped.*secrets/i);
    expect(guard).toContain("GITHUB_OUTPUT");
    expect(guard).toContain("configured=false");
    expect(guard).toContain("configured=true");
  });

  test("every step after the credentials guard is gated on the guard output", () => {
    expect(deploySteps.length).toBe(7);
    for (const step of deploySteps.slice(1)) {
      expect(step).toMatch(
        /^\s+if:\s*steps\.credentials\.outputs\.configured == 'true'\s*$/m
      );
    }
  });

  test("deploy checks out, installs with the pinned toolchain, migrates, then deploys", () => {
    expect(deployJob).toContain("uses: actions/checkout@v4");
    expect(deployJob).toContain("uses: oven-sh/setup-bun@v2");
    expect(deployJob).toMatch(/bun-version:\s*"1\.4\.0"/);
    expect(deployJob).toContain("uses: actions/setup-node@v4");
    expect(deployJob).toMatch(/node-version:\s*"22"/);
    expect(deployJob).toContain("bun install --frozen-lockfile");

    const install = deployJob.indexOf("bun install --frozen-lockfile");
    const migrate = deployJob.indexOf("bun run db:migrate:remote");
    const deploy = deployJob.indexOf("bun run deploy:accounts");
    expect(install).toBeGreaterThan(-1);
    expect(migrate).toBeGreaterThan(install);
    expect(deploy).toBeGreaterThan(migrate);
  });

  test("deploy adds no actions beyond those used by verify", () => {
    const actions = [...workflow.matchAll(/uses:\s*(\S+)/g)].map((match) => match[1]);
    expect(new Set(actions)).toEqual(
      new Set([
        "actions/checkout@v4",
        "oven-sh/setup-bun@v2",
        "actions/setup-node@v4",
      ])
    );
  });

  test("workflow never references Google or Resend secrets", () => {
    expect(workflow).not.toMatch(/GOOGLE|RESEND/i);
  });
});
