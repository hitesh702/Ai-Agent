import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import { cpSync, existsSync, mkdtempSync, realpathSync, rmSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

const [suite, ...files] = process.argv.slice(2);
if (!["unit", "integration", "security", "probe", "verify"].includes(suite)) throw new Error("Unknown suite");
const root = mkdtempSync(join(realpathSync(tmpdir()), "smartcall-tests-"));
const original = statSync(root);
const env = { PATH: process.env.PATH, HOME: root, TMPDIR: root, NODE_ENV: "test",
  DOTENV_CONFIG_PATH: "/dev/null", NEXT_TELEMETRY_DISABLED: "1" };
let child;
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    process.exitCode = 1;
    child?.kill(signal);
  });
}

try {
  // The generated Prisma enum module calls dotenv relative to its own real path.
  // Copy dependencies too. A node_modules symlink would point back to the real .env.
  for (const source of ["app", "component", "lib", "tests", "public", "node_modules",
    "package.json", "tsconfig.json", "next.config.ts", "postcss.config.mjs", "eslint.config.mjs", "proxy.ts", "instrumentation.ts",
    ".gitignore", ".env.example", "scripts/mongo-tests.json", "scripts/mongo-worker.ts",
    "scripts/disposable-mongo.ts", "scripts/test-http.ts", "scripts/unit-network.cjs"]) {
    cpSync(source, join(root, source), {
      recursive: true, verbatimSymlinks: true,
      filter: path => path === ".env.example" || !basename(path).startsWith(".env"),
    });
  }
  const load = createRequire(join(root, "package.json"));
  for (const id of ["@prisma/client", ".prisma/client/default", "mongoose", "tsx"]) {
    if (!realpathSync(load.resolve(id)).startsWith(root + "/node_modules/")) {
      throw new Error("Test dependency escaped workspace");
    }
  }
  if (existsSync(join(root, ".env"))) throw new Error("Unsafe test workspace");
  const unit = suite === "unit";
  if (unit) {
    // The source hygiene test checks the actual repository index with git ls-files.
    env.GIT_DIR = execFileSync("git", ["rev-parse", "--absolute-git-dir"], { env, encoding: "utf8" }).trim();
    env.GIT_WORK_TREE = root;
  }
  console.log("Isolated dependencies and environment verified", root);
  const run = async (args, childEnv = env) => {
    child = spawn(process.execPath, args, { cwd: root, env: childEnv, stdio: "inherit" });
    const [code] = await once(child, "exit");
    if (code !== 0) process.exitCode = 1;
    return code;
  };
  if (suite === "verify") {
    const productionEnv = { ...env, NODE_ENV: "production" };
    const buildArgs = ["node_modules/next/dist/bin/next", "build", "--webpack"];
    for (const args of [
      ["node_modules/eslint/bin/eslint.js"],
      ["node_modules/next/dist/bin/next", "typegen"],
      ["node_modules/typescript/bin/tsc", "--noEmit", "--pretty", "false", "--incremental", "false"],
      buildArgs,
    ]) {
      if (await run(args, productionEnv) !== 0) break;
    }
  } else {
    const args = unit ? ["--require", "./scripts/unit-network.cjs", "--import", "tsx", "--test", ...files]
      : ["--require", "tsx/cjs", "scripts/disposable-mongo.ts", suite, ...files];
    await run(args);
  }
} finally {
  const current = statSync(root);
  if (original.dev !== current.dev || original.ino !== current.ino || realpathSync(root) !== root) {
    throw new Error("Refusing cleanup of replaced test workspace");
  }
  rmSync(root, { recursive: true });
  if (existsSync(root)) throw new Error("Incomplete workspace cleanup");
  console.log("Removed test workspace", root);
}
