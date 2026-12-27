/** One conversation, in words that fit every provider. The adapters translate it. */

export interface ToolCall {
  id: string;
  name: string;
  args: unknown;
  /** The model wrote something that is not JSON. */
  broken?: boolean;
}

export type Message =
  | { role: 'user'; text: string; /** Said to the model, not shown to people: the time, the page they look at. */ context?: string }
  | {
      role: 'assistant';
      text: string;
      calls: ToolCall[];
      /** The answer as the provider sent it. Some must get it back unchanged, see `print`. */
      raw?: unknown;
      /** Which model, instructions and tools it came from. `raw` goes back only to exactly those. */
      print?: string;
    }
  | { role: 'tools'; results: Array<{ id: string; name: string; text: string; error: boolean }> };

export interface TurnInput {
  system: string;
  tools: Array<{ name: string; description: string; schema: Record<string, unknown> }>;
  messages: Message[];
  print: string;
  signal?: AbortSignal;
  onText?(delta: string): void;
}

export interface Turn {
  text: string;
  calls: ToolCall[];
  raw: unknown;
  stop: 'end' | 'tools' | 'length' | 'refusal';
  usage: { input: number; output: number };
}

/** Where to reach a model. */
export interface Endpoint {
  provider: ProviderId;
  url: string;
  model: string;
  key: string;
}

export interface ModelInfo {
  id: string;
  name?: string;
  free?: boolean;
}

export interface Adapter {
  turn(at: Endpoint, input: TurnInput): Promise<Turn>;
  models(at: Endpoint, signal?: AbortSignal): Promise<ModelInfo[]>;
}

export const PROVIDER_IDS = ['anthropic', 'openai', 'gemini', 'grok', 'deepseek', 'mistral', 'groq', 'openrouter', 'nvidia', 'ollama', 'lmstudio', 'vllm', 'custom'] as const;
export type ProviderId = (typeof PROVIDER_IDS)[number];

/** Something went wrong, said so that a person can act on it. */
export class ProviderError extends Error {
  constructor(message: string, readonly status = 0, /** What the provider said, for deciding what to try next. */ readonly detail = '') {
    super(message);
  }
}
