/**
 * How to connect people's own AI agents to Nexora's MCP server. Only agents
 * whose own documentation describes this way of connecting are listed.
 */

export interface AgentSetup {
  id: string;
  name: string;
  /** Whose documentation this follows. */
  docs?: string;
  note?: string;
  steps: Array<{ text: string; code?: string; file?: string }>;
}

/** Stands where the token goes until there is one. */
export const TOKEN_PLACE = 'nxr_YOUR_TOKEN';

export function agentSetups(url: string, token = TOKEN_PLACE): AgentSetup[] {
  const variable = { text: 'Put the token where the agent finds it, for example in your shell profile:', code: `export NEXORA_TOKEN="${token}"` };
  return [
    {
      id: 'claude-code',
      name: 'Claude Code',
      docs: 'https://code.claude.com/docs/en/mcp',
      steps: [
        { text: 'Run this on your computer. Add "--scope user" to have it in every project.', code: `claude mcp add --transport http nexora ${url} --header "Authorization: Bearer ${token}"` },
        { text: 'Start Claude Code and check it with /mcp.' },
      ],
    },
    {
      id: 'codex',
      name: 'Codex',
      docs: 'https://developers.openai.com/codex/mcp',
      note: 'Works with the ChatGPT account you use Codex with.',
      steps: [variable, { text: 'Add this:', file: '~/.codex/config.toml', code: `[mcp_servers.nexora]\nurl = "${url}"\nbearer_token_env_var = "NEXORA_TOKEN"` }],
    },
    {
      id: 'gemini-cli',
      name: 'Gemini CLI',
      docs: 'https://geminicli.com/docs/tools/mcp-server/',
      steps: [
        { text: 'Run this on your computer. Add "--scope user" to have it in every project.', code: `gemini mcp add --transport http --header "Authorization: Bearer ${token}" nexora ${url}` },
        { text: 'Start Gemini CLI and check it with /mcp.' },
      ],
    },
    {
      id: 'opencode',
      name: 'OpenCode',
      docs: 'https://opencode.ai/docs/mcp-servers/',
      note: 'Uses whichever model you picked in OpenCode.',
      steps: [
        variable,
        {
          text: 'Add this:',
          file: 'opencode.jsonc',
          code: JSON.stringify({ mcp: { servers: { nexora: { type: 'remote', url, oauth: false, headers: { Authorization: 'Bearer {env:NEXORA_TOKEN}' } } } } }, null, 2),
        },
      ],
    },
    {
      id: 'hermes',
      name: 'Hermes Agent',
      docs: 'https://hermes-agent.nousresearch.com/docs/user-guide/features/mcp',
      steps: [
        { text: 'Put the token here:', file: '~/.hermes/.env', code: `NEXORA_TOKEN=${token}` },
        { text: 'Add this, then use /reload mcp or restart it:', file: '~/.hermes/config.yaml', code: `mcp_servers:\n  nexora:\n    url: "${url}"\n    headers:\n      Authorization: "Bearer \${NEXORA_TOKEN}"` },
      ],
    },
    {
      id: 'other',
      name: 'Another one',
      note: 'Any agent that can use a remote MCP server over Streamable HTTP with a header of its own.',
      steps: [
        { text: 'Address:', code: url },
        { text: 'Header:', code: `Authorization: Bearer ${token}` },
      ],
    },
  ];
}
