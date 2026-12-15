#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

// multipart: model takes multipart/form-data instead of JSON.
// size: model accepts width/height.
const MODELS = {
  "@cf/black-forest-labs/flux-1-schnell": { multipart: false, size: false },
  "@cf/black-forest-labs/flux-2-klein-4b": { multipart: true, size: true },
  "@cf/black-forest-labs/flux-2-klein-9b": { multipart: true, size: true },
} as const;
type ModelId = keyof typeof MODELS;
const DEFAULT_MODEL: ModelId = "@cf/black-forest-labs/flux-1-schnell";

const IMAGE_DIR = process.env.IMAGE_DIR || join(homedir(), "Pictures", "claude-images");

function fail(text: string) {
  return { isError: true, content: [{ type: "text" as const, text }] };
}

function slugify(s: string): string {
  const slug = s
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "");
  return slug || "image";
}

function detectFormat(b: Buffer): { ext: string; mime: string } | null {
  if (b[0] === 0xff && b[1] === 0xd8) return { ext: "jpg", mime: "image/jpeg" };
  if (b.subarray(0, 4).toString("hex") === "89504e47") return { ext: "png", mime: "image/png" };
  if (b.subarray(0, 4).toString() === "RIFF" && b.subarray(8, 12).toString() === "WEBP")
    return { ext: "webp", mime: "image/webp" };
  return null;
}

function uniquePath(base: string, ext: string): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}`;
  let p = join(IMAGE_DIR, `${stamp}_${base}.${ext}`);
  for (let i = 2; existsSync(p); i++) p = join(IMAGE_DIR, `${stamp}_${base}-${i}.${ext}`);
  return p;
}

const server = new McpServer({ name: "cf-image-mcp", version: "1.0.0" });

server.registerTool(
  "generate_image",
  {
    description:
      "Generate an image with Cloudflare Workers AI and save it to the local image folder. " +
      "Returns the saved file path and the image. Default model flux-1-schnell is cheap (~170/day free) " +
      "and always 1024x1024; flux-2-klein-4b/9b support width/height and look better but cost far more " +
      "(9b ~7/day free). Only use a klein model if the user asks for higher quality or a specific size.",
    inputSchema: {
      prompt: z.string().min(1).max(2048).describe("Description of the image"),
      model: z.enum(Object.keys(MODELS) as [ModelId, ...ModelId[]]).optional().describe(`Default ${DEFAULT_MODEL}`),
      width: z.number().int().positive().optional().describe("Pixels. Ignored by flux-1-schnell"),
      height: z.number().int().positive().optional().describe("Pixels. Ignored by flux-1-schnell"),
      filename: z.string().optional().describe("Base name for the file (slugified; date prefix and extension are added)"),
    },
  },
  async ({ prompt, model = DEFAULT_MODEL, width, height, filename }) => {
    const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
    const token = process.env.CLOUDFLARE_API_TOKEN;
    const missing = [!accountId && "CLOUDFLARE_ACCOUNT_ID", !token && "CLOUDFLARE_API_TOKEN"].filter(Boolean);
    if (missing.length) {
      return fail(`Missing environment variable(s): ${missing.join(", ")}. Add them to the MCP server config (claude mcp add ... -e NAME=value) and restart Claude Code.`);
    }

    const spec = MODELS[model];
    const notes: string[] = [];
    if (!spec.size && (width || height)) notes.push(`${model} does not support width/height, so they were ignored (output is 1024x1024).`);

    let body: string | FormData;
    if (spec.multipart) {
      body = new FormData();
      body.append("prompt", prompt);
      if (width) body.append("width", String(width));
      if (height) body.append("height", String(height));
    } else {
      body = JSON.stringify({ prompt });
    }

    let res: Response;
    try {
      res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${model}`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          ...(spec.multipart ? {} : { "Content-Type": "application/json" }),
        },
        body,
        signal: AbortSignal.timeout(120_000),
      });
    } catch (e) {
      return fail(`Could not reach Cloudflare (network error or timeout): ${(e as Error).message}`);
    }

    const raw = await res.text();
    let json: any;
    try {
      json = JSON.parse(raw);
    } catch {
      json = null;
    }
    const cfErrors = json?.errors?.map((e: any) => `${e.code ?? ""} ${e.message ?? ""}`.trim()).join("; ") || raw.slice(0, 300);

    if (res.status === 401 || res.status === 403) {
      return fail(`Cloudflare rejected the credentials (HTTP ${res.status}). Check that CLOUDFLARE_API_TOKEN is valid and has Workers AI permission, and that CLOUDFLARE_ACCOUNT_ID is correct. Details: ${cfErrors}`);
    }
    if (res.status === 429 || /neuron|daily free allocation/i.test(cfErrors)) {
      return fail(`The Workers AI daily free limit (10,000 neurons) is used up, or requests are rate-limited. It resets at 00:00 UTC. Details: ${cfErrors}`);
    }
    if (!res.ok) {
      return fail(`Cloudflare returned HTTP ${res.status}: ${cfErrors}`);
    }

    const b64 = json?.result?.image;
    if (typeof b64 !== "string" || !b64) {
      return fail(`Unexpected response from Cloudflare (no result.image): ${raw.slice(0, 300)}`);
    }
    const bytes = Buffer.from(b64, "base64");
    const fmt = detectFormat(bytes);
    if (!fmt) {
      return fail("Cloudflare returned data that is not a recognized image (JPEG/PNG/WebP).");
    }

    let path: string;
    try {
      mkdirSync(IMAGE_DIR, { recursive: true });
      path = uniquePath(slugify(filename || prompt), fmt.ext);
      writeFileSync(path, bytes, { flag: "wx" });
    } catch (e) {
      return fail(`Image generated but could not be saved to ${IMAGE_DIR}: ${(e as Error).message}`);
    }

    return {
      content: [
        { type: "text" as const, text: [`Saved: ${path}`, `Model: ${model}`, ...notes].join("\n") },
        { type: "image" as const, data: b64, mimeType: fmt.mime },
      ],
    };
  },
);

await server.connect(new StdioServerTransport());
console.error(`cf-image-mcp running, saving to ${IMAGE_DIR}`);
