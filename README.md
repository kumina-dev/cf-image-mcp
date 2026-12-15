# cf-image-mcp

A local MCP server (stdio) that lets Claude Code generate images with [Cloudflare Workers AI](https://developers.cloudflare.com/workers-ai/) on the free tier.

It provides one tool, `generate_image`. The tool saves the image to a local folder and returns both the file path and the image, so Claude can see what it made.

## Requirements

- Node.js 23.6 or newer. The server runs the TypeScript source directly, so there's no build step.
- A Cloudflare account and an API token with Workers AI permission. To create the token, go to **My Profile → API Tokens → Create Token** and use the **Workers AI** template.

## Setup

```powershell
git clone https://github.com/kumina-dev/cf-image-mcp.git
cd cf-image-mcp
npm install
```

## Environment variables

| Variable | Required | Description |
|---|---|---|
| `CLOUDFLARE_ACCOUNT_ID` | yes | Your Cloudflare account ID |
| `CLOUDFLARE_API_TOKEN` | yes | API token with Workers AI permission |
| `IMAGE_DIR` | no | Where images are saved. Default: `%USERPROFILE%\Pictures\claude-images` (created if missing) |

Set them as user environment variables. Restart your editor or terminal afterwards so the new values load:

```powershell
[Environment]::SetEnvironmentVariable('CLOUDFLARE_ACCOUNT_ID', '<your-account-id>', 'User')
[Environment]::SetEnvironmentVariable('CLOUDFLARE_API_TOKEN', '<your-api-token>', 'User')
```

## Add to Claude Code

Register the server for all projects (PowerShell):

```powershell
claude mcp add cf-image -s user "--" node C:\path\to\cf-image-mcp\src\index.ts
```

The server inherits the environment variables set above. To pass them explicitly instead, add `-e CLOUDFLARE_ACCOUNT_ID=<id> -e CLOUDFLARE_API_TOKEN=<token>` before `"--"`. Be aware that Claude Code then stores the token in plain text in `~/.claude.json`.

Restart Claude Code and run `/mcp` to check that `cf-image` is connected. Then ask, for example: *"Generate an image of a lighthouse at dusk."*

## Tool: `generate_image`

| Param | Description |
|---|---|
| `prompt` | Required. Description of the image. |
| `model` | Optional. One of the models below. |
| `width`, `height` | Optional. Only used by the FLUX.2 klein models. |
| `filename` | Optional. Base name for the file. The date and extension are added automatically. |

Files are saved as `YYYY-MM-DD_HHmm_<slug>.jpg`. If a file with that name already exists, a number is appended.

## Models

| Model | Notes |
|---|---|
| `@cf/black-forest-labs/flux-1-schnell` | Default. Cheap, about 170 images per day on the free 10,000 neurons. Always 1024×1024. |
| `@cf/black-forest-labs/flux-2-klein-4b` | Better quality, supports width/height, costs more. |
| `@cf/black-forest-labs/flux-2-klein-9b` | Best quality, about 7 images per day on the free tier. |

The free allocation resets daily at 00:00 UTC. When it runs out, the tool returns a clear message instead of failing.

## License

MIT
