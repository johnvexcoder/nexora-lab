import { anthropic } from './anthropic';
import { chat } from './chat';
import { responses } from './responses';
import type { Adapter, ProviderId } from './types';

/**
 * The providers Nexora offers. One is only here when its maker documents an
 * API with everything the copilot needs: tools, streaming and a key a person
 * can get. And a connection is only used after a real test, see connections.ts.
 */

export interface Provider {
  label: string;
  /** What people know it by. */
  about: string;
  kind: 'cloud' | 'local';
  adapter: Adapter;
  url: string;
  /** Local servers have an address of their own. */
  ownUrl: boolean;
  key: 'required' | 'optional';
  keyUrl?: string;
  /** What to try first; the real list comes from the provider. */
  model?: string;
  free?: string;
  hint?: string;
  maxTokens?: number;
  /** A field with the model's reasoning that has to be sent back. */
  replay?: 'reasoning_content' | 'reasoning_details';
}

const cloud = { kind: 'cloud', ownUrl: false, key: 'required' } as const;
const local = { kind: 'local', ownUrl: true, key: 'optional', adapter: chat } as const;

export const PROVIDERS: Record<ProviderId, Provider> = {
  anthropic: { ...cloud, label: 'Claude', about: 'Anthropic', adapter: anthropic, url: 'https://api.anthropic.com/v1', keyUrl: 'https://platform.claude.com/keys/api-keys', model: 'claude-opus-5-5', hint: 'Needs an API key with credit. A Claude chat subscription has no key; connect Claude Code instead.' },
  openai: { ...cloud, label: 'ChatGPT', about: 'OpenAI', adapter: responses, url: 'https://api.openai.com/v1', keyUrl: 'https://platform.openai.com/api-keys', hint: 'Needs an API key with credit. A ChatGPT account has no key; connect Codex instead.' },
  gemini: { ...cloud, label: 'Gemini', about: 'Google', adapter: chat, url: 'https://generativelanguage.googleapis.com/v1beta/openai', keyUrl: 'https://aistudio.google.com/apikey', free: 'Google has a free tier with limits for some models.', hint: 'On the free tier Google may use what is sent to improve its products, and people may read it. With billing switched on it does not.' },
  grok: { ...cloud, label: 'Grok', about: 'xAI', adapter: responses, url: 'https://api.grok.com/v1', keyUrl: 'https://console.x.ai/team/default/api-keys', hint: 'Needs an API key with credit. A Grok or X subscription alone has none.' },
  deepseek: { ...cloud, label: 'DeepSeek', about: 'DeepSeek', adapter: chat, url: 'https://api.deepseek.com', keyUrl: 'https://platform.deepseek.com/api_keys', replay: 'reasoning_content' },
  mistral: { ...cloud, label: 'Mistral', about: 'Mistral AI', adapter: chat, url: 'https://api.mistral.ai/v1', keyUrl: 'https://console.mistral.ai/api-keys' },
  groq: { ...cloud, label: 'Groq', about: 'Open models such as Llama and Qwen, very fast', adapter: chat, url: 'https://api.groq.com/openai/v1', keyUrl: 'https://console.groq.com/keys', free: 'Has a free plan with limits per minute and day.' },
  openrouter: { ...cloud, label: 'OpenRouter', about: 'One key for models of many makers', adapter: chat, url: 'https://openrouter.ai/api/v1', keyUrl: 'https://openrouter.ai/settings/keys', free: 'Models marked free cost nothing, with 20 requests a minute and 50 a day.', maxTokens: 8_192, replay: 'reasoning_details' },
  nvidia: { ...cloud, label: 'NVIDIA', about: 'Open models hosted by NVIDIA', adapter: chat, url: 'https://integrate.api.nvidia.com/v1', keyUrl: 'https://build.nvidia.com/settings/api-keys', free: 'Free for trying out, with limits.', hint: 'The free trial is not for confidential or personal data. Not every model can use tools; the test tells.', maxTokens: 4_096 },
  ollama: { ...local, label: 'Ollama', about: 'Models on your own hardware: Hermes, Llama, Qwen and others', url: 'http://ollama.lan:11434/v1', free: 'Free. Nothing leaves your network.', hint: 'Start Ollama with OLLAMA_HOST=0.0.0.0 so that Nexora can reach it, and OLLAMA_CONTEXT_LENGTH=32000 or more. Pick a model that can use tools.' },
  lmstudio: { ...local, label: 'LM Studio', about: 'Models on your own computer', url: 'http://desktop.lan:1234/v1', free: 'Free. Nothing leaves your network.', hint: 'Turn on "Serve on Local Network" in its server settings, and load the model with a context of 32,000 tokens or more.' },
  vllm: { ...local, label: 'vLLM', about: 'Models on your own servers', url: 'http://gpu.lan:8000/v1', free: 'Free. Nothing leaves your network.', hint: 'Start it with --enable-auto-tool-choice and the --tool-call-parser of your model (hermes for Hermes and Qwen 2.5).' },
  custom: { ...local, label: 'Something else', about: 'Anything with an OpenAI-compatible Chat Completions API', url: '', hint: 'Enter the address up to the part before /chat/completions.' },
};

export const adapterFor = (id: ProviderId): Adapter => PROVIDERS[id].adapter;
