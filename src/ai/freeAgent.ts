/* Glue between the free router and the office: real replies for agents hired
 *  on the Free AI engine, with visible routing trail in the terminal. */

import { routeChat, type RouteOutcome, type RouteMessage } from './router';
import { useStore, type Agent } from '@/store/store';

export const FREE_ENGINE = 'free-route';

export function isFreeAgent(a: Pick<Agent, 'engine'>): boolean {
  return a.engine === FREE_ENGINE;
}

/** Pretty label for a model id in the UI. */
export function modelLabel(model: string): string {
  if (model === 'auto-free') return 'auto · best free';
  if (model.startsWith('free:')) return model.slice(5) + ' (pin)';
  return model;
}

export function freeSystemPrompt(agent: Pick<Agent, 'name' | 'role'>): string {
  return (
    `You are ${agent.name}, the office ${agent.role.toLowerCase()}. ` +
    `Your boss is a human running a small team of AI agents. ` +
    `Answer in at most 3 short sentences, plain text, no markdown, no headers. ` +
    `Sound like a competent colleague: short, human, no baby talk.`
  );
}

export function buildMessages(
  agent: Pick<Agent, 'name' | 'role'>,
  userText: string,
  history?: Array<{ role: 'user' | 'assistant'; content: string }>
): RouteMessage[] {
  return [
    { role: 'system', content: freeSystemPrompt(agent) },
    ...(history ?? []),
    { role: 'user', content: userText }
  ];
}

/** Run a route and push its trail into the agent's terminal.
 *  Returns the outcome; the caller renders the reply (or the fallback). */
export async function routeIntoTerminal(
  agent: Agent,
  messages: RouteMessage[],
  push: (line: { text: string; kind: 'cmd' | 'out' | 'sys' | 'err' | 'thought' }) => void,
  autoShift: boolean
): Promise<RouteOutcome> {
  push({ text: '→ routing free models…', kind: 'sys' });
  const out = await routeChat({
    messages,
    preferredModel: agent.model,
    autoShift
  });
  const trail = out.ok ? out.result.trail : out.trail;
  for (const line of trail) push({ text: line, kind: 'sys' });
  if (out.ok) {
    push({ text: `✓ ${out.result.providerLabel} · ${out.result.model} (${out.result.ms}ms)`, kind: 'sys' });
  }
  return out;
}

/** Simulation thought: real text when the free route is available and not
 *  cooling down; null means "use the local mock thought". */
export async function maybeRealThought(agent: Agent, taskText: string): Promise<string | null> {
  if (!isFreeAgent(agent)) return null;
  const settings = useStore.getState().settings;
  // Simulation traffic must stay polite toward free tiers.
  const { routeCooldownRemaining } = await import('./router');
  if (routeCooldownRemaining() > 0) return null;

  const out = await routeIntoTerminal(
    agent,
    buildMessages(agent, `Current work: ${taskText}. Think out loud about what you are doing and why, in one or two sentences.`),
    (line) => useStore.getState().pushLine(agent.id, line),
    settings.autoShift
  );
  if (out.ok) return out.result.text;
  // All providers cooling/down — stay quiet in the terminal beyond the trail
  // and let the mock thought carry the roleplay.
  return null;
}
