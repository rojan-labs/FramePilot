/** Homepage and pricing FAQ. Keep answers aligned with current product behavior. */
export interface FaqItem {
  q: string;
  a: string;
}

export const FAQ: FaqItem[] = [
  {
    q: 'What is FramePilot?',
    a: 'A desktop video editor with an AI agent built into the timeline. Cut by hand, or describe the change and let the agent make it. Either way the result is ordinary timeline edits you can open and undo.',
  },
  {
    q: 'Does it replace Premiere or Resolve?',
    a: 'For demos, screen recordings, talking-head video, podcasts and shorts, yes. For grading a feature film or heavy compositing, not yet.',
  },
  {
    q: 'What does the agent actually change?',
    a: 'Only your timeline, and only through the same typed, validated operations the manual tools use. That is why one undo takes back a whole run.',
  },
  {
    q: 'Is my footage private?',
    a: 'Footage, projects and renders stay on your machine. Hosted AI runs only with a provider you set up yourself.',
  },
  {
    q: 'What does it cost?',
    a: '$25 a month, or $199 a year (about $16.58 a month). Same editor either way.',
  },
  {
    q: 'How does the license work?',
    a: 'Dodo Payments handles checkout and sends a license key. Paste it into FramePilot once.',
  },
  {
    q: 'Which platforms?',
    a: 'macOS, Windows and Linux, as a native desktop app.',
  },
  {
    q: 'Which AI providers?',
    a: 'Anthropic, NVIDIA, OpenRouter, Groq, Google Gemini, Ollama and DeepSeek, plus an offline mock. Features depend on what your provider supports.',
  },
  {
    q: 'Can other AI tools drive it?',
    a: 'Yes. FramePilot runs an MCP server, so any MCP client can use the same guarded editing tools.',
  },
  {
    q: 'Can I cancel? Refunds?',
    a: 'Cancel anytime from the customer portal on your receipt. Full refund within 14 days.',
  },
];
