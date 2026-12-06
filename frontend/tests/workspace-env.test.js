import { expect, test } from "bun:test";
import { copyFile, mkdir, mkdtemp, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

test("Python commands load the root .env from the frontend directory", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "datascraper-env-"));
  try {
    await mkdir(path.join(root, "frontend"));
    await mkdir(path.join(root, "src/datascraper"), { recursive: true });
    await mkdir(path.join(root, "datascraper/workspace"), { recursive: true });
    await writeFile(path.join(root, "pyproject.toml"), '[project]\nname="workspace-env-fixture"\nversion="0.0.0"\nrequires-python=">=3.13"\n[tool.uv]\npackage=false\n');
    await writeFile(path.join(root, "datascraper/__init__.py"), "");
    await writeFile(path.join(root, "datascraper/workspace/__init__.py"), "");
    await writeFile(path.join(root, "datascraper/workspace/__main__.py"), 'import json, os\nprint(json.dumps({"marker": os.getenv("WORKSPACE_ENV_PROBE")}))\n');
    await copyFile(new URL("../src/lib/server/workspace.ts", import.meta.url), path.join(root, "frontend/workspace.ts"));
    await writeFile(path.join(root, ".env"), "WORKSPACE_ENV_PROBE=fixture-value\n");

    const probe = async (inherited) => {
      const env = { ...process.env, UV_OFFLINE: "1" };
      delete env.WORKSPACE_ENV_PROBE;
      if (inherited !== undefined) env.WORKSPACE_ENV_PROBE = inherited;
      const child = Bun.spawn([process.execPath, "-e", 'import { runWorkspace } from "./workspace.ts"; console.log(JSON.stringify(await runWorkspace(["probe"])));'], {
        cwd: path.join(root, "frontend"), env, stdout: "pipe", stderr: "pipe",
      });
      const [stdout, stderr, exitCode] = await Promise.all([
        new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
      ]);
      expect(exitCode, stderr).toBe(0);
      return JSON.parse(stdout);
    };

    expect(await probe()).toEqual({ marker: "fixture-value" });
    expect(await probe("shell-value")).toEqual({ marker: "shell-value" });
    await unlink(path.join(root, ".env"));
    expect(await probe()).toEqual({ marker: null });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 20_000);
