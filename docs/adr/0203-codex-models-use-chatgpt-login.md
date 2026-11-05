# ADR 0203 — Codex models use the ChatGPT login

- **Status:** Accepted
- **Date:** 2026-10-29
- **Amends:** ADR 0105 (provider transport; adds one documented direct API exception).
- **Relates to:** ADR 0033 (streaming and cancellation), ADR 0035 (typed provider errors),
  ADR 0171 (desktop login provider boundary).
- **Decided by:** maintainer request, 2026-10-29: add a Codex login provider alongside Claude.

## Context

The desktop app can use Claude through the user's Claude Code login, but OpenAI models currently
require an API key. Reusing the Codex app-server would add another independent agent runtime; that
runtime owns an agent loop and local tools, which could escape FramePilot's registered-tool and
patch-validation path. Reusing the Codex CLI's private credential store would also couple the app
to an undocumented file and credential format.

OpenAI documents a public-client Sign in with ChatGPT flow for Open Source clients and a direct
Responses API path for ChatGPT plan usage. That flow returns function calls to the client and does
not require an API key. The published flow specifies PKCE, `state`, `nonce`, a loopback callback,
ID-token verification, and a protected local credential record. It also requires streaming and
`store: false`, and documents a narrower request-parameter surface than API-key use.

Settings previously exposed hardcoded Claude model suggestions and a free-text Codex model id.
Both login providers need an account-backed model selector so the choices reflect the active
login. Users also need a per-provider reasoning control without losing FramePilot's automatic
per-stage reasoning when they do not set one.

## Decision

1. Add `openai-codex` as a desktop-only provider. Settings says **Continue with ChatGPT** and uses
   the OS browser. The callback binds to `127.0.0.1` on an ephemeral port at `/auth/callback`.
   Each attempt gets a random `state`, OIDC `nonce`, and PKCE verifier. The host ID remains stable
   across sign-out. First-time registration uses OpenAI's `dynamic_agent_client` entry point and
   saves the issued client ID for subsequent sign-ins.
2. Validate the returned ID token's RS256 signature against OpenAI's published JWKS, then check
   issuer, audience, expiration, nonce and subject. Require the ChatGPT plan-use, refresh and
   resource scopes before saving. Do not replace an existing registration unless the identity
   matches.
3. Store the token record in a separate file encrypted by Electron `safeStorage`; do not send
   tokens through renderer IPC or put them in plaintext `ai-config.json`. The renderer receives
   only readiness. A logout removes the encrypted record. The runtime-only provider config gets a
   token callback and Electron network transport from main.
4. Call `POST https://api.openai.com/v1/responses` with `stream: true` and `store: false`. Move
   system messages into `instructions`, send the remaining transcript as text, and send only the
   current FramePilot function schemas. Return function calls to the orchestrator; never execute
   them in the provider. Keep the app's existing `ResilientProvider` as the only retry authority,
   but mark ChatGPT plan-usage limit errors non-retryable as the documented recovery requires.
5. Leave browser support and vision out of this slice. Do not use the Codex app-server, Codex CLI
   credentials, shell, local file tools, hosted MCP, or undocumented plan endpoints. Usage is
   categorized as ChatGPT plan usage, not as a metered OpenAI API-key bill.
6. Load models for the two login providers in desktop main. ChatGPT uses the documented
   `GET /v1/models` catalog, filtered to visible entries and mapped from model ids/display names;
   Claude uses the installed Agent SDK's `supportedModels()` without sending an inference prompt.
   Keep both credential paths in main. Add an optional Low/Medium/High reasoning setting for each
   provider; Automatic leaves the existing request/stage choice in control, and an explicit
   setting takes precedence. Default the Codex login model to `gpt-6-luna`.

## Consequences

- Desktop users with eligible ChatGPT plan access can use Codex-family models without an API key.
- OpenAI controls account eligibility, model availability, quotas and rate limits. A saved login
  is not a guarantee that every account can call every model.
- The provider sends text only; visual editing still requires a provider with a supported image
  path. Model selection is account-backed, with `gpt-6-luna` as the default; account availability
  still determines whether that default can be called.
- The provider intentionally omits `temperature`, `max_output_tokens` and other fields excluded
  by OpenAI's documented plan-usage limitations. It does not estimate API list-price dollars.
- A successful account sign-in and live tool call must be confirmed with an eligible account
  before this plan item is marked complete. Mocked OAuth, refresh and streaming tests prove the
  adapter contract but cannot prove account eligibility.

## References

- [OpenAI: Registration and sign-in](https://developers.openai.com/siwc/token-sharing-open-source/sign-in)
- [OpenAI: Models and inference](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference)
- [OpenAI: Preview limitations](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations)
- [OpenAI: GPT-6 Luna model](https://developers.openai.com/api/docs/models/gpt-6-luna)
- [Anthropic: Effort levels](https://platform.claude.com/docs/en/build-with-claude/effort)
