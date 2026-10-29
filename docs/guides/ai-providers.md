# AI Providers

FramePilot uses one provider interface across hosted, gateway, and local models. The
active provider is selected in **Settings > AI > Providers** or through
`FRAMEPILOT_AI_PROVIDER`.

Every hosted provider is served by a LangChain chat model (ADR 0105). FramePilot's own HTTP
clients were removed on 2026-08-07 after measurement showed the LangChain path faster on
every latency figure and the only one reporting prompt-cache counts. There is no switch
between implementations, and `FRAMEPILOT_AI_PROVIDER_IMPL` is no longer read — delete it if
you have it set. Three providers use dedicated paths: `mock`, so the offline path works with
no network at all; `claude-agent-sdk`, which reaches Claude through a spawned `claude` process
(your existing Claude Code login) (ADR 0171); and `openai-codex`, which uses ChatGPT OAuth and
the Responses API (ADR 0203).

Provider selection changes model transport and capability. It does not change editing
authority. Every provider remains behind the same tool registry, input schemas, patch
validation, host authorization, usage events, cancellation, and completion rules.

## Supported provider ids

```text
anthropic
claude-agent-sdk
openai-codex
nvidia
openrouter
vercel-gateway
groq
google
ollama
deepseek
openai-compatible
mock
```

## Configuration summary

| Provider id         | Required or typical values                                                                                                                  | Transport                              |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| `anthropic`         | `ANTHROPIC_API_KEY`, `ANTHROPIC_MODEL`, optional `ANTHROPIC_BASE_URL`                                                                       | Anthropic Messages API                 |
| `claude-agent-sdk`  | `FRAMEPILOT_CLAUDE_AGENT_SDK_MODEL` (full id only); no key — uses the `claude` login                                                                       | Spawned `claude` process (desktop only)|
| `openai-codex`      | Optional `FRAMEPILOT_OPENAI_CODEX_MODEL`; no key — use **Continue with ChatGPT** in desktop Settings | OpenAI Responses API (desktop only)     |
| `nvidia`            | `NVIDIA_API_KEY`, `NVIDIA_MODEL`, optional `NVIDIA_BASE_URL`                                                                                | OpenAI-compatible chat API             |
| `openrouter`        | `OPENROUTER_API_KEY`, `OPENROUTER_MODEL`, optional `OPENROUTER_BASE_URL`                                                                    | OpenAI-compatible chat API             |
| `vercel-gateway`    | `AI_GATEWAY_API_KEY`, `AI_GATEWAY_MODEL`, optional `AI_GATEWAY_BASE_URL`                                                                    | OpenAI-compatible chat API             |
| `groq`              | `GROQ_API_KEY`, `GROQ_MODEL`, optional `GROQ_BASE_URL`                                                                                      | OpenAI-compatible chat API             |
| `google`            | `GOOGLE_API_KEY`, `GOOGLE_MODEL`, optional `GOOGLE_BASE_URL`                                                                                | Native Gemini REST API                 |
| `ollama`            | `OLLAMA_MODEL`, optional `OLLAMA_BASE_URL` and `OLLAMA_API_KEY`                                                                             | Local OpenAI-compatible endpoint       |
| `deepseek`          | `DEEPSEEK_API_KEY`, `DEEPSEEK_MODEL`, optional `DEEPSEEK_BASE_URL`                                                                          | OpenAI-compatible chat API             |
| `openai-compatible` | **required** `FRAMEPILOT_OPENAI_COMPATIBLE_BASE_URL`, `FRAMEPILOT_OPENAI_COMPATIBLE_MODEL`, optional `FRAMEPILOT_OPENAI_COMPATIBLE_API_KEY` | OpenAI-compatible chat API             |
| `mock`              | No credentials                                                                                                                              | Deterministic in-process test provider |

The complete environment reference lives in [`.env.example`](../../.env.example) and
[`configuration.md`](configuration.md).

## Selecting a provider

```bash
FRAMEPILOT_AI_PROVIDER=mock
```

The desktop Settings interface can store provider and model choices for normal use. Keep
`.env` for local development, CI-safe defaults, base URL overrides, and services that are
not yet represented by a settings control.

One provider and model own an entire request. Planning, editing, repair, and completion
do not silently jump between providers midway through a run. The one deliberate exception
is the routing step, which you can opt into moving — see [Model tiers](#model-tiers).

## Model tiers

Not every model call needs the same model. FramePilot labels each call with a cost class —
`small`, `mid` or `large` — and one call is `small` today: the **route classifier**
(ADR 0055), the single short call at the top of a turn that reads your command and decides
whether it is a greeting, a question, a planned edit, or an agent run. It is a
classification, not judgement about your footage, and a cheap fast model does it well.

Point it somewhere cheaper with either variable — the provider, the model, or both:

```bash
# Keep editing on Claude, route on Haiku.
FRAMEPILOT_TIER_SMALL_MODEL=claude-haiku-4-5

# Or send routing to a different provider entirely.
FRAMEPILOT_TIER_SMALL_PROVIDER=groq
FRAMEPILOT_TIER_SMALL_MODEL=llama-3.1-8b-instant
```

`FRAMEPILOT_TIER_MID_*` and `FRAMEPILOT_TIER_LARGE_*` exist and resolve the same way, but
nothing is routed by them yet: the editing turns are `mid`/`large` and stay on the provider
you selected.

Rules worth knowing:

- **Unset changes nothing.** With neither variable set for a tier, that tier uses
  `FRAMEPILOT_AI_PROVIDER` (or the Settings choice on desktop) exactly as before. This is
  opt-in by construction, so a default install is unaffected.
- **Setting only `_MODEL`** keeps the active provider and swaps the model — the usual case,
  since a provider almost always offers a smaller model of its own.
- **Setting only `_PROVIDER`** uses that provider's own credentials and model
  (`GROQ_API_KEY` / `GROQ_MODEL` for `groq`, and so on), so no new key variables exist.
- **A missing key degrades, it does not break.** If the tier's provider cannot be built,
  the desktop app logs it and that tier falls back to the active provider rather than
  failing to start.
- **Routing accuracy is yours to verify.** A smaller model classifies well in practice, but
  if you see turns taking the wrong route after setting this, unset it — that is the whole
  cost of backing out.

## Mock

`mock` is the deterministic default for automated tests and offline development.

- No key or network is required.
- Responses and tool calls are reproducible.
- It exercises orchestration and patch paths without measuring live-model quality.
- It should stay representative when tools, events, or contracts change.

A passing mock test does not prove that every live model follows tool instructions equally
well.

## Anthropic

```bash
FRAMEPILOT_AI_PROVIDER=anthropic
ANTHROPIC_API_KEY=sk-ant-...
ANTHROPIC_MODEL=claude-opus-4-8
ANTHROPIC_BASE_URL=https://api.anthropic.com
```

The adapter uses Anthropic's native message, content block, tool-use, streaming, usage, and
image shapes. Vision is available only when the selected model is recognized as
vision-capable by the current capability policy.

## Claude via your Claude Code login

```bash
FRAMEPILOT_AI_PROVIDER=claude-agent-sdk
FRAMEPILOT_CLAUDE_AGENT_SDK_MODEL=claude-opus-5
```

No API key: the Claude Agent SDK reads the credential the `claude` CLI already stored when
you ran `claude login`, so this spends your Claude subscription rather than an API account
(ADR 0171). It is **desktop only** — it spawns the `claude` binary, which the browser build
cannot do. Set the model to a **full id, never a short alias** like `opus`: the context
meter sizes the window by matching the id against the model catalog, and an alias matches
nothing. It is deliberately absent from the browser's provider list, so it cannot be
mistaken for an `anthropic` variant with a different credential.

In desktop **Settings → AI**, choose **Load models** to read the models supported by your
current Claude Code login. The list comes from the installed Claude Agent SDK; it does not
run an inference request. Choose **Refresh models** after changing your Claude login. A saved
model stays usable if it is absent from the returned list, and **Custom model id…** accepts a
new full id. The **Reasoning** menu offers **Automatic**, **Low**, **Medium**, and **High**.
Automatic preserves FramePilot's per-stage choice; a fixed level applies to every request sent
through this provider.

### The warm process

Every call spawns a fresh `claude` process, and that spawn is about 0.9 s of the
~3.9 s a call costs before its first thinking token (TRACKING.md §W1). Once a
tool-bearing call finishes, the provider starts the next process at once — same
system prompt, same tool set, prompt still pending — while the orchestrator runs
the step's tools and builds the next transcript. The next call with a matching
shape feeds that process instead of spawning; a mismatch (a stage that withheld
tools, a newly loaded domain) abandons it and spawns cold. A process nobody takes
within 60 s is abandoned, and a call with no tools (the classifier, a chat reply)
never pre-spawns. `FRAMEPILOT_AGENT_SDK_PREWARM=0` turns it off. Measured
against SDK 0.3.268: first stream event 2.2 s cold, 1.3 s warm.

## Codex models via your ChatGPT login

```bash
FRAMEPILOT_AI_PROVIDER=openai-codex
FRAMEPILOT_OPENAI_CODEX_MODEL=gpt-6-luna
```

On desktop, open **Settings → AI → Codex (your ChatGPT login)** and choose **Continue with
ChatGPT**. FramePilot opens the system browser, completes OpenAI's documented Sign in with
ChatGPT loopback OAuth flow, and stores the credentials in Electron's encrypted local storage.
No OpenAI API key is needed. The first authorization registers FramePilot as a client; later
sign-ins reuse the issued client ID. Only one ChatGPT account is stored at a time. Disconnect
removes the encrypted login while preserving this installation's stable host identifier.

The provider sends text and registered function schemas to `POST /v1/responses` with streaming
enabled and `store: false`. Model function calls return to FramePilot's existing orchestrator,
which validates each call and invokes the registered tool. Codex's own agent loop, shell, local
file access and private CLI credential store are not used. This follows OpenAI's [Sign in with
ChatGPT authorization flow](https://developers.openai.com/siwc/token-sharing-open-source/sign-in)
and [models and inference contract](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference).

After sign-in, Settings loads the models returned for that ChatGPT account from OpenAI's
`GET /v1/models` endpoint. Only entries marked as visible are offered, with their display
names shown in the selector; the request stays in desktop main and the access token never
crosses renderer IPC. **Refresh models** reloads the account list. The default model is
`gpt-6-luna`; if it is not in an account's list, the saved id remains available and a full
model id can also be entered manually.

The **Reasoning** menu offers **Automatic**, **Low**, **Medium**, and **High**. Automatic lets
FramePilot's per-stage choice reach the model. A fixed level overrides that choice for every
request made through this provider. The same Settings controls are available for the Claude
Code login provider.

The account must have ChatGPT plan access to the direct Responses API flow and the selected model.
Availability and limits come from the account. FramePilot shows token usage but does not estimate
an API-key dollar charge for this plan-usage provider. The current adapter sends text only: image
frames, hosted MCP and Responses parameters outside the documented plan-usage subset are not
available through this provider. Use a vision-capable provider for edits that depend on seeing a
shot. ChatGPT plan-usage limit errors stop without automatic retries; temporary usage-check
failures use the app's bounded retry behavior.

This provider is desktop only. It does not appear in the browser build or localStorage config.


## NVIDIA

```bash
FRAMEPILOT_AI_PROVIDER=nvidia
NVIDIA_API_KEY=nvapi-...
NVIDIA_MODEL=<tool-capable-model-id>
NVIDIA_BASE_URL=https://integrate.api.nvidia.com/v1
```

NVIDIA chat uses the shared OpenAI-compatible provider path. Visual embeddings are a
separate media-intelligence capability with separate keys:

```bash
FRAMEPILOT_NVIDIA_EMBEDDINGS_KEYS=key-one,key-two
```

Or set the same keys per-user in **Settings → AI → Media intelligence → On-device
embeddings key** (comma-separated), which forwards them with the index/search request
instead of requiring a server-side env var.

Those embedding keys can rotate on failure. Configuring them permits selected sampled
frames to leave the device for hosted embedding generation. This is distinct from giving the
chat model visual access to the current edit.

If a **TwelveLabs** key is also configured, it wins: the engine resolves the hosted
backend before the on-device embedder, and Settings names the backend that will actually
run. Clear the TwelveLabs key to fall back to on-device embeddings. See
[`twelvelabs-understanding.md`](./twelvelabs-understanding.md).

## OpenRouter

```bash
FRAMEPILOT_AI_PROVIDER=openrouter
OPENROUTER_API_KEY=...
OPENROUTER_MODEL=<provider/model>
OPENROUTER_BASE_URL=https://openrouter.ai/api/v1
```

OpenRouter exposes many upstream models through one OpenAI-compatible endpoint. Select a
model that supports the tools and context required by the requested edit. Model names alone
do not guarantee reliable tool use, streaming usage, or vision.

## Vercel AI Gateway

```bash
FRAMEPILOT_AI_PROVIDER=vercel-gateway
AI_GATEWAY_API_KEY=...
AI_GATEWAY_MODEL=anthropic/claude-sonnet-4.6
AI_GATEWAY_BASE_URL=https://ai-gateway.vercel.sh/v1
```

Like OpenRouter, the gateway fronts many upstream vendors behind one OpenAI-compatible
endpoint, and model ids are `provider/model` slugs — a bare id is rejected. Create the key
in the Vercel dashboard under **AI Gateway**; `AI_GATEWAY_API_KEY` is Vercel's own name for
it, so a machine already set up for Vercel tooling needs no second variable.

FramePilot reads that static key only. Vercel's OIDC flow (`VERCEL_OIDC_TOKEN`, refreshed
by `vercel env pull`) is deliberately not used: those tokens expire in about a day, and a
desktop editor cannot assume the Vercel CLI is installed to renew them.

Model choice still decides capability. Pick a slug whose upstream model supports the tool
use, context, and vision the requested edit needs.

## Groq

```bash
FRAMEPILOT_AI_PROVIDER=groq
GROQ_API_KEY=gsk_...
GROQ_MODEL=<tool-capable-model-id>
GROQ_BASE_URL=https://api.groq.com/openai/v1
```

Groq chat uses the shared OpenAI-compatible path. Groq-backed ASR is configured separately
through `FRAMEPILOT_ASR_GROQ_MODEL` and the transcription settings. Chat-provider selection
does not automatically select the transcription backend.

## Google Gemini

```bash
FRAMEPILOT_AI_PROVIDER=google
GOOGLE_API_KEY=...
GOOGLE_MODEL=<gemini-model-id>
GOOGLE_BASE_URL=https://generativelanguage.googleapis.com/v1beta
```

The Google adapter uses Gemini-native contents, function declarations, function responses,
streaming, usage, and image parts. Tool and image conversion belongs in the adapter so the
orchestrator remains provider-neutral.

## Removed: GitHub Models and GitHub Copilot

Both were removed on 2026-08-07. They needed a bespoke token exchange (and, for Copilot,
IDE-style client headers) that no other provider requires, and neither earned its
maintenance cost. `FRAMEPILOT_AI_PROVIDER=github` / `github-copilot` are no longer valid
values, and `GITHUB_MODELS_PAT`, `GITHUB_MODELS_MODEL`, `GITHUB_COPILOT_TOKEN` and
`GITHUB_COPILOT_MODEL` are no longer read.

If either was your active provider, the app falls back to the offline `mock` provider —
which does not call any model — so pick a real one in Settings. For an OpenAI-compatible
endpoint, OpenRouter is the closest replacement.

## Ollama

```bash
FRAMEPILOT_AI_PROVIDER=ollama
OLLAMA_MODEL=<installed-model>
OLLAMA_BASE_URL=http://127.0.0.1:11434/v1
OLLAMA_API_KEY=
```

Ollama keeps model inference local by default. The selected local model still needs enough
context and dependable tool calling for the workflow. Small local models can be useful for
focused requests and can struggle with long, multi-step agent runs.

A configured `OLLAMA_API_KEY` is sent as an `Authorization: Bearer` header, for an Ollama
behind an authenticating reverse proxy. Note that this provider speaks Ollama's **own**
API (`/api/chat`), not the OpenAI-compatible one — a `/v1` suffix on the base URL is
stripped. To reach an OpenAI-compatible server, use the `openai-compatible` provider
below instead.

Ollama and other compatible proxies can reject sampling parameters supported by another
model. When a response explicitly states that `temperature` is unsupported or deprecated,
FramePilot can retry once without that field and remember the model capability for the
provider instance. Unrelated request failures are not retried through this negotiation.

## OpenAI-compatible server

```bash
FRAMEPILOT_AI_PROVIDER=openai-compatible
FRAMEPILOT_OPENAI_COMPATIBLE_BASE_URL=http://127.0.0.1:8000/v1
FRAMEPILOT_OPENAI_COMPATIBLE_MODEL=<model-the-server-serves>
FRAMEPILOT_OPENAI_COMPATIBLE_API_KEY=
```

For any server that speaks OpenAI's `/chat/completions` contract but is not one of the
named services above: vLLM, LM Studio, llama.cpp's server, LiteLLM, a corporate gateway,
or a local proxy. In Settings > AI it appears as **OpenAI-compatible server**, with a
Server URL field.

This is the only provider with **no default endpoint**. The URL is the entire
configuration, and without one the provider fails immediately with a message saying so
rather than falling back to another service's API. It is also the reason not to reuse a
named provider's base-URL override for this purpose: each of those owns a single URL slot
pointed at its own service, so borrowing one makes that service unusable and mislabels
the connection in Settings.

The API key is optional — most self-hosted servers ignore it. A placeholder is sent when
none is configured, because the OpenAI client refuses to construct without one; a server
that does check the header receives the real key.

Per-request sampling settings are forwarded consistently across OpenRouter, the Vercel AI
Gateway, NVIDIA, and
custom OpenAI-compatible servers. When FramePilot sets a temperature, the adapter sends
that exact value; when it does not, the field is omitted so the selected model or gateway
retains its own default.

Because the served model can be anything, FramePilot sizes context from the configured
model id when it recognises it and otherwise applies a conservative floor. Set the model
id to what the server actually serves.

## DeepSeek

```bash
FRAMEPILOT_AI_PROVIDER=deepseek
DEEPSEEK_API_KEY=...
DEEPSEEK_MODEL=deepseek-chat
DEEPSEEK_BASE_URL=https://api.deepseek.com
```

DeepSeek uses the shared OpenAI-compatible path. Reasoning-capable responses can include a
separate reasoning field, which is normalized into FramePilot's reasoning event stream rather
than mixed into the visible answer.

## Vision capability

Vision support is conservative and model-specific.

A vision-capable run can receive `get_frame`. The tool renders a composited frame from the
current working project through the Python export compiler and attaches the image to a later
provider request using the provider's native image format.

A vision-capable run also sees the **images the editor attaches** in the AI sidebar as
pictures, not only as their measured profile (size, palette, tone). The desktop host loads each
image reference through the engine's `POST /references/still` (1024 px longest edge; PNG only
when a pixel is actually transparent, JPEG otherwise) and the SDK attaches it, labelled with its
reference id, to the message carrying the request. In agent mode it rides in its own message
below the cache boundary, because the Claude Agent SDK provider turns everything above the
boundary into a text-only system prompt. A text-only model gets the measured lines alone; the
orchestrator withholds the pictures (`Orchestrator#budgeted`), and the host does not load them.
Reference **videos** stay measured profiles. See ADR 0186.

A `get_frame` card shows the frame the model was given when it is expanded. The desktop host
writes it into `media/<project>/attachments/frame-<hash>.<ext>` and the event carries the path,
so no image bytes cross IPC, the durable run log, or the saved conversation.

A provider being listed here does not mean every model on that provider supports images. A
text-only or unrecognized model must not receive a visual-inspection path that would let it
claim to have seen the edit.

Visual embeddings, TwelveLabs media understanding, transcription, and `get_frame` are
separate capabilities. They can use different services and credentials.

## Provider failures

Errors from a provider are typed before they reach the run, from the HTTP status the SDK
reports: `401`/`403` and other 4xx are permanent and fail immediately, while `429`, `5xx`
and transport faults are retried under the single retry policy. A misconfigured endpoint
therefore surfaces its message at once instead of after a full retry budget.

Error bodies are made readable before display. A wrong base URL is usually answered by an
HTML error page from whatever server is listening; FramePilot extracts the reason from it
(`Cannot POST /api/chat`) rather than showing the markup.

## Usage reporting

OpenAI-compatible streamed requests ask providers to include usage. When a provider returns
usage, FramePilot reports model calls, tokens, and available cost information. When a model
was called but the provider returns no usage, the UI reports that usage was not provided. It
does not label the run as free or as a zero-token run.

## Provider-neutral safety contract

Every provider must preserve these rules:

1. The model sees only tools allowed for the request and current capability state.
2. Tool input is validated before execution.
3. Read and analysis tools cannot mutate the project.
4. Mutation tools produce typed operations or patches.
5. Host authority and revision checks decide whether a mutation can commit.
6. Cancellation stops provider work and prevents late mutation.
7. Tool results and model context are bounded.
8. Visual completion is claimed only when visual evidence was actually supplied.
9. Missing capability degrades explicitly.
10. Secrets are never placed in project JSON or ordinary model context.

## Adding a provider

1. Implement the provider interface in `packages/ai-sdk`.
2. Normalize request messages, tools, streaming, tool calls, usage, errors, cancellation, and
   optional image content.
3. Register the provider id and settings metadata.
4. Add environment variables to `.env.example` and `configuration.md`.
5. Add deterministic tests for request mapping, streaming, tool-call assembly, malformed
   responses, usage, cancellation, and any parameter negotiation.
6. Verify the provider cannot bypass the canonical tool and patch boundaries.
7. Update this guide, the changelog when user-visible, and the current plan entry.

Read [`../architecture/ai-engine.md`](../architecture/ai-engine.md),
[`../api/ai-tools.md`](../api/ai-tools.md), and the AI safety material under
[`.agents/`](../../.agents) before changing the provider layer.
