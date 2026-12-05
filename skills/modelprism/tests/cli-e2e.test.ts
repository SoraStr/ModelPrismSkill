import { execFile } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const execFileAsync = promisify(execFile);
const __dirname = dirname(fileURLToPath(import.meta.url));
const skillRoot = resolve(__dirname, "..");

async function runBundle(
  bundlePath: string,
  args: string[],
  envExtra: Record<string, string> = {}
): Promise<{ stdout: string; stderr: string; json: Record<string, unknown> }> {
  const { stdout, stderr } = await execFileAsync(process.execPath, [bundlePath, ...args], {
    encoding: "utf8",
    maxBuffer: 10 * 1024 * 1024,
    env: { ...process.env, ...envExtra },
  });
  return { stdout, stderr, json: JSON.parse(stdout) as Record<string, unknown> };
}

describe("Black-Box Standalone CLI E2E (Zero node_modules Isolation)", () => {
  let server: http.Server;
  let baseUrl = "";
  let isolatedDir = "";
  let isolatedBundle = "";
  const validSig = "CAQS" + Buffer.from("z".repeat(96), "utf8").toString("base64");
  const secretKey = "sk-secret-e2e-never-leak-987654321";

  beforeAll(async () => {
    // Copy ONLY scripts/modelprism.mjs and data/ into an isolated /tmp directory with ZERO node_modules!
    isolatedDir = mkdtempSync(join(tmpdir(), "modelprism-skill-isolated-"));
    cpSync(resolve(skillRoot, "scripts/modelprism.mjs"), join(isolatedDir, "scripts/modelprism.mjs"));
    cpSync(resolve(skillRoot, "data"), join(isolatedDir, "data"), { recursive: true });
    isolatedBundle = join(isolatedDir, "scripts/modelprism.mjs");

    // Local mock HTTP relay:
    // - /v1/models -> returns claude-opus-5-5, claude-sonnet-5-5, gpt-4o
    // - /v1/messages -> supports claude-opus-5-5 (strict 1-bit signature!), returns 404 for claude-chat-only
    // - /v1/chat/completions -> serves fallback + gpt-4o
    server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        const rawBody = Buffer.concat(chunks).toString("utf8");
        const url = req.url ?? "/";

        if (req.method === "GET" && url === "/v1/models") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              data: [
                { id: "claude-opus-5-5" },
                { id: "claude-chat-only" },
                { id: "gpt-4o" },
                { id: "text-embedding-3-large" },
              ],
            })
          );
          return;
        }

        const body = rawBody ? (JSON.parse(rawBody) as Record<string, unknown>) : {};
        const model = String(body.model ?? "");
        const isRgb = rawBody.includes("R,G,B");
        const answer = isRgb ? "70,130,180" : "#3A7FC4";

        if (url === "/v1/messages") {
          if (model === "claude-chat-only") {
            res.writeHead(404, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "Not found on /v1/messages" }));
            return;
          }
          const messages = (body.messages ?? []) as Array<{ content?: unknown }>;
          const thinkingTurn = messages.find(
            (m) => Array.isArray(m.content) && m.content.some((b: { type?: string }) => b.type === "thinking")
          );
          if (thinkingTurn) {
            const sig = (thinkingTurn.content as Array<{ signature?: string }>)[0]?.signature;
            if (sig !== validSig) {
              res.writeHead(400, { "Content-Type": "application/json" });
              res.end(JSON.stringify({ error: { message: "Invalid thinking signature" } }));
              return;
            }
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(
              JSON.stringify({
                id: "msg_011ChiGDQonE1WvsFzQRrXvR",
                model,
                stop_reason: "end_turn",
                content: [{ type: "text", text: "OK" }],
                usage: { input_tokens: 100, output_tokens: 3 },
              })
            );
            return;
          }

          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              id: "msg_011ChiGDPi3B3wZs3yruSS7v",
              model,
              stop_reason: "end_turn",
              content: [
                { type: "thinking", thinking: "", signature: validSig },
                { type: "text", text: answer },
              ],
              usage: {
                input_tokens: 84,
                output_tokens: 38,
                output_tokens_details: { thinking_tokens: 30 },
                service_tier: "standard",
              },
            })
          );
          return;
        }

        if (url === "/v1/chat/completions") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              id: "chatcmpl-mock-1",
              model,
              choices: [{ finish_reason: "stop", message: { role: "assistant", content: answer } }],
              usage: { prompt_tokens: 65, completion_tokens: 8 },
            })
          );
          return;
        }

        res.writeHead(404);
        res.end("not found");
      });
    });

    await new Promise<void>((resolveReady) => {
      server.listen(0, "127.0.0.1", () => {
        const addr = server.address();
        if (addr && typeof addr === "object") {
          baseUrl = `http://127.0.0.1:${addr.port}/v1`;
        }
        resolveReady();
      });
    });
  });

  afterAll(async () => {
    await new Promise<void>((r) => server?.close(() => r()));
    if (isolatedDir && existsSync(isolatedDir)) {
      rmSync(isolatedDir, { recursive: true, force: true });
    }
  });

  it("runs all 11 subcommands cleanly from an isolated directory without node_modules and never leaks API keys", async () => {
    const baselinesFile = join(isolatedDir, "custom-baselines.json");
    const env = {
      MODELPRISM_API_KEY: secretKey,
      MODELPRISM_BASELINES_FILE: baselinesFile,
    };

    // 1. library list & show
    const libList = await runBundle(isolatedBundle, ["library", "list", "--query", "claude-opus-5.5"], env);
    expect(libList.json.ok).toBe(true);
    expect(libList.json.total).toBe(1);

    const libShow = await runBundle(isolatedBundle, ["library", "show", "--id", "anthropic/claude-opus-5.5"], env);
    expect((libShow.json.model as { id: string }).id).toBe("anthropic/claude-opus-5.5");

    // 2. discover (filters out text-embedding-3-large)
    const disc = await runBundle(isolatedBundle, ["discover", "--base-url", baseUrl, "--quiet"], env);
    expect(disc.json.ok).toBe(true);
    expect(disc.json.totalFound).toBe(3);

    // 3. check (Claude auto -> Anthropic Messages succeeds + sig-check + markdown report)
    const checkOut = join(isolatedDir, "check.json");
    const checkMd = join(isolatedDir, "check.md");
    const chk = await runBundle(
      isolatedBundle,
      [
        "check",
        "--base-url",
        baseUrl,
        "--model",
        "claude-opus-5-5",
        "--preset",
        "quick",
        "--with-sig",
        "--out",
        checkOut,
        "--report-md",
        checkMd,
        "--quiet",
      ],
      env
    );
    expect(chk.json.ok).toBe(true);
    expect(chk.json.protocolUsed).toBe("anthropic-messages");
    expect((chk.json.sigCheck as { status: string }).status).toBe("verified_strict");
    expect(chk.stdout).not.toContain(secretKey);
    expect(chk.stderr).not.toContain(secretKey);
    expect(readFileSync(checkOut, "utf8")).not.toContain(secretKey);
    expect(readFileSync(checkMd, "utf8")).toContain("ModelPrism");

    // 4. check (Claude auto -> /v1/messages 404 -> seamless fallback to openai-chat!)
    const chkFb = await runBundle(
      isolatedBundle,
      ["check", "--base-url", baseUrl, "--model", "claude-chat-only", "--preset", "quick", "--quiet"],
      env
    );
    expect(chkFb.json.ok).toBe(true);
    expect(chkFb.json.protocolUsed).toBe("openai-chat");
    expect(chkFb.json.protocolFallbackFrom).toBe("anthropic-messages");

    // 5. audit + 6. offline forensics
    const auditOut = join(isolatedDir, "audit.json");
    const aud = await runBundle(
      isolatedBundle,
      [
        "audit",
        "--base-url",
        baseUrl,
        "--models",
        "claude-opus-5-5,claude-chat-only",
        "--preset",
        "quick",
        "--out",
        auditOut,
        "--quiet",
      ],
      env
    );
    expect(aud.json.ok).toBe(true);
    expect((aud.json.forensics as { endpointCount: number }).endpointCount).toBe(2);

    const forenMd = join(isolatedDir, "foren.md");
    const foren = await runBundle(
      isolatedBundle,
      ["forensics", "--input", auditOut, "--report-md", forenMd, "--quiet"],
      env
    );
    expect(foren.json.ok).toBe(true);
    expect(existsSync(forenMd)).toBe(true);

    // 7. compare (cross_provider)
    const cmp = await runBundle(
      isolatedBundle,
      [
        "compare",
        "--base-url-a",
        baseUrl,
        "--model-a",
        "claude-opus-5-5",
        "--model-b",
        "claude-chat-only",
        "--mode",
        "cross_provider",
        "--preset",
        "quick",
        "--quiet",
      ],
      env
    );
    expect(cmp.json.ok).toBe(true);
    expect((cmp.json.report as { verdict: string }).verdict).toBe("same_model");
    expect((cmp.json.report as { lowBudgetScreening?: boolean }).lowBudgetScreening).toBe(true);

    // 8. sig-check (self & cross)
    const sig = await runBundle(
      isolatedBundle,
      ["sig-check", "--base-url", baseUrl, "--model", "claude-opus-5-5", "--quiet"],
      env
    );
    expect((sig.json.result as { status: string }).status).toBe("verified_strict");

    // 9. Subagent self-audit: plan -> score -> score-compare
    const planPath = join(isolatedDir, "self-plan.json");
    const pl = await runBundle(
      isolatedBundle,
      ["plan", "--preset", "stealth", "--claimed", "anthropic/claude-opus-5.5", "--out", planPath],
      env
    );
    expect(pl.json.totalCalls).toBe(32);
    const planObj = JSON.parse(readFileSync(planPath, "utf8")) as {
      jobs: Array<{ trialKey: string }>;
    };
    const respPathA = join(isolatedDir, "resp-a.json");
    const respPathB = join(isolatedDir, "resp-b.json");
    writeFileSync(
      respPathA,
      JSON.stringify(planObj.jobs.map((j) => ({ trialKey: j.trialKey, rawText: "--color: #3A7FC4;" })))
    );
    writeFileSync(
      respPathB,
      JSON.stringify(planObj.jobs.map((j) => ({ trialKey: j.trialKey, rawText: "--color: #3A7FC4;" })))
    );

    const sc = await runBundle(
      isolatedBundle,
      [
        "score",
        "--input",
        respPathA,
        "--plan",
        planPath,
        "--source-mode",
        "subagent_self_audit",
        "--harness",
        "Claude Code",
      ],
      env
    );
    expect(sc.json.ok).toBe(true);
    expect((sc.json.caveat as { harness: string }).harness).toBe("Claude Code");

    const scCmp = await runBundle(
      isolatedBundle,
      [
        "score-compare",
        "--input-a",
        respPathA,
        "--input-b",
        respPathB,
        "--plan-a",
        planPath,
        "--label-a",
        "default",
        "--label-b",
        "lite",
      ],
      env
    );
    expect((scCmp.json.report as { verdict: string }).verdict).toBe("same_model");

    // 10. baseline enroll -> list -> delete
    const enr = await runBundle(
      isolatedBundle,
      [
        "baseline",
        "enroll",
        "--base-url",
        baseUrl,
        "--model",
        "gpt-4o",
        "--id",
        "custom/test-model",
        "--preset",
        "quick",
        "--quiet",
      ],
      env
    );
    expect(enr.json.ok).toBe(true);
    expect(enr.json.id).toBe("custom/test-model");

    const blList = await runBundle(isolatedBundle, ["baseline", "list"], env);
    expect(blList.json.total).toBe(1);

    const blDel = await runBundle(isolatedBundle, ["baseline", "delete", "--id", "custom/test-model"], env);
    expect(blDel.json.deleted).toBe(true);
    expect(blDel.json.remaining).toBe(0);
  }, 30000);
});
