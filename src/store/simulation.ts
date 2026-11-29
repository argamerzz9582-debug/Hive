/* Synthetic event stream — the office actually moves while the real CLI/pty
 * wiring from the desktop app has no equivalent on Android. Same idea as the
 * desktop's store/mockEvents.ts: agents plan, use tools, report, and occasionally
 * stop for the human. Everything here is clearly simulated; nothing phones home. */

import { useStore, type Agent, type StationKind, type StatusKind, type Task } from './store';
import { maybeRealThought, isFreeAgent } from '@/ai/freeAgent';

const STATION_BY_TOOL: Record<string, StationKind> = {
  Read: 'shelf', Edit: 'shelf', Write: 'shelf', Grep: 'shelf', Glob: 'shelf',
  Bash: 'terminal',
  WebFetch: 'web', WebSearch: 'web',
  TodoWrite: 'board',
  MCP: 'board'
};

interface ToolSample {
  tool: string;
  what: string;
  lines: string[];
  thought: string;
}

const TOOLS: ToolSample[] = [
  {
    tool: 'Read', what: 'reading SPEC.md',
    lines: ['● Read SPEC.md', '   read 412 lines.'],
    thought: 'Pulling up the spec so I can confirm the state machine before touching the implementation.'
  },
  {
    tool: 'Edit', what: 'editing PixelPanel.tsx',
    lines: ['● Edit src/components/PixelPanel.tsx', '   +14 / -3'],
    thought: 'Tightening the panel border math — the inner stroke was a pixel off in inset mode.'
  },
  {
    tool: 'Bash', what: 'running tests',
    lines: ['● Bash npm test', '   ✓ 24 passed'],
    thought: 'Running the suite to make sure nothing regressed before I move on.'
  },
  {
    tool: 'WebFetch', what: 'fetching docs',
    lines: ['● WebFetch https://docs.example.com/hooks', '   ok 200 (1.2kb)'],
    thought: 'Grabbing the hooks doc to double-check the payload shape — my memory of the field names is hazy.'
  },
  {
    tool: 'Glob', what: 'searching for skill files',
    lines: ['● Glob **/*.skill.md', '   23 matches'],
    thought: 'Enumerating the skill files so I can walk each one and look for stale script paths.'
  },
  {
    tool: 'TodoWrite', what: 'updating the board',
    lines: ['● TodoWrite 4 items'],
    thought: 'Splitting the remaining work into four discrete tasks so I can track them as I go.'
  },
  {
    tool: 'Write', what: 'writing memory notes',
    lines: ['● Write memory/decisions.md', '   +38'],
    thought: 'Recording what we decided so the next session does not re-litigate it.'
  },
  {
    tool: 'MCP', what: 'querying the tracker',
    lines: ['● mcp__linear__list_issues', '   12 open issues'],
    thought: 'Checking the tracker for anything new that belongs on our board.'
  }
];

const DONE_LINES = [
  '✓ done — ready for review.',
  '✓ finished, tests green.',
  '✓ wrapped up. Notes written to memory.',
  '✓ complete. Handing back to Michael.'
];

const SEED_TASKS: Array<{ title: string; description?: string; assignee?: string; priority: number }> = [
  { title: 'Draft the Q4 research brief', description: 'Collect the top five competitor moves and summarize each in three bullets.', priority: 1 },
  { title: 'Fix the login redirect loop', description: 'Repro on Android Chrome, then patch the callback path.', priority: 0 },
  { title: 'Write the launch announcement', description: 'Voice: short, human, no baby talk. 200 words.', priority: 2 },
  { title: 'Audit the MCP catalog', description: 'Flag servers with stale scripts or missing scopes.', priority: 2 },
  { title: 'Plan next sprint', description: 'Pull from the ask-me pile and size with the team.', priority: 1 },
  { title: 'Summarize customer interviews', description: 'Six calls, one page, bold the surprises.', priority: 1 },
  { title: 'Refresh the pricing page copy', description: 'Keep the numbers honest; cut the adjectives.', priority: 3 }
];

const SEED_MEMORY: Array<Omit<import('./store').MemoryEntry, 'id' | 'updatedAt'>> = [
  { title: 'Office voice', body: 'Copy is short and human. Think Tom Nook’s signage, not Saturday morning cartoons.', tags: ['design', 'voice'], agent: 'Michael' },
  { title: 'Retry policy', body: 'Two retries with backoff, then surface to the human. Never loop silently.', tags: ['ops'], agent: 'Dwight' },
  { title: 'Launch window', body: 'Targeting the first week of December; assets freeze one week before.', tags: ['plan'], agent: 'Pam' }
];

const SEED_ASKS = [
  { agent: 'Dwight', character: 'dwight' as const, q: 'Can I use bypass permissions for the deploy script?', options: ['Allow once', 'Allow always', 'No — show me first'], recommended: 0 },
  { agent: 'Michael', character: 'michael' as const, q: 'Spend cap: this run burned 42% of the daily budget. Keep going?', options: ['Keep going', 'Cap it at 50%', 'Stop now'], recommended: 1 }
];

const rand = <T,>(arr: readonly T[]): T => arr[Math.floor(Math.random() * arr.length)];
const between = (a: number, b: number) => a + Math.floor(Math.random() * (b - a + 1));

let timer: ReturnType<typeof setInterval> | null = null;

export function seedOffice() {
  const st = useStore.getState();
  if (st.agents.length > 0 || st.tasks.length > 0) return;

  // Michael, the orchestrator, always has a desk (seat 0).
  st.hire({
    name: 'Michael', role: 'Orchestrator', engine: 'claude-code',
    model: 'claude-sonnet-4.5', character: 'michael', seat: 0
  });

  const cast: Array<{
    name: string; role: string; engine: string; model: string;
    character: import('@/scene/office/castRoster').OfficeCharacterName; seat: number;
  }> = [
    { name: 'Dwight', role: 'Head of Security', engine: 'claude-code', model: 'claude-sonnet-4.5', character: 'dwight', seat: 1 },
    { name: 'Jim', role: 'Sales', engine: 'codex', model: 'gpt-5.1-codex', character: 'jim', seat: 2 },
    { name: 'Pam', role: 'Designer', engine: 'gemini-cli', model: 'gemini-3-flash', character: 'pam', seat: 3 },
    { name: 'Kevin', role: 'Analyst', engine: 'claude-code', model: 'claude-haiku-4.5', character: 'kevin', seat: 4 },
    { name: 'Angela', role: 'Reviewer', engine: 'codex', model: 'gpt-5-codex', character: 'angela', seat: 5 }
  ];
  for (const c of cast) {
    if (Math.random() < 0.85) st.hire(c);
  }

  for (const t of SEED_TASKS.slice(0, 5)) st.addTask(t);
  for (const m of SEED_MEMORY) st.addMemory(m);
  for (const a of SEED_ASKS) {
    if (Math.random() < 0.6) st.addAsk(a);
  }

  st.logActivity('Michael clocked in and opened the floor', 'system');
  useStore.getState().patchAgent(useStore.getState().agents[0]?.id ?? '', { status: 'idle' });
}

export function startSimulation() {
  if (timer) return;
  seedOffice();
  timer = setInterval(tick, between(2000, 2800));
}

export function stopSimulation() {
  if (timer) clearInterval(timer);
  timer = null;
}

function tick() {
  const st = useStore.getState();
  if (!st.settings.onboarded && st.agents.length === 0) return;

  const roll = Math.random();

  // 1. Keep the board moving.
  if (roll < 0.42) progressTasks();
  // 2. Move one agent along its state machine.
  else if (roll < 0.88) stepAgent();
  // 3. Remember something.
  else if (roll < 0.93) remember();
  // 4. Ask the human.
  else maybeAsk();
}

function stepAgent() {
  const st = useStore.getState();
  const agents = st.agents.filter((a) => a.status !== 'blocked');
  if (agents.length === 0) return;
  const agent = rand(agents);

  switch (agent.status) {
    case 'idle': {
      // Head to a station and start thinking.
      const station: StationKind = Math.random() < 0.35 ? 'cafe' : 'board';
      st.patchAgent(agent.id, {
        status: 'thinking',
        action: station === 'cafe' ? 'grabbing coffee' : 'planning the next move',
        station
      });
      st.pushLine(agent.id, { text: '● thinking…', kind: 'sys' });
      break;
    }
    case 'thinking': {
      const tool = rand(TOOLS);
      st.patchAgent(agent.id, {
        status: 'working',
        action: `${tool.tool.toLowerCase()}: ${tool.what}`,
        station: STATION_BY_TOOL[tool.tool] ?? 'desk'
      });
      st.pushLine(agent.id, { text: tool.lines[0], kind: 'cmd' });
      const free = isFreeAgent(agent);
      setTimeout(() => {
        void (async () => {
          const s2 = useStore.getState();
          const a2 = s2.agents.find((x) => x.id === agent.id);
          if (!a2 || a2.status !== 'working') return;
          for (const l of tool.lines.slice(1)) s2.pushLine(a2.id, { text: l, kind: 'out' });
          // Free AI agents think out loud with a REAL routed model reply; the
          // mock thought is only the fallback when every provider is cooling.
          let thought = tool.thought;
          if (free) {
            const real = await maybeRealThought(a2, tool.what);
            if (real) thought = real;
          }
          const s3 = useStore.getState();
          s3.pushLine(a2.id, { text: thought, kind: 'thought' });
          s3.patchAgent(a2.id, { tokens: a2.tokens + between(400, 3200) });
        })();
      }, between(700, 1400));
      break;
    }
    case 'working': {
      const finish = Math.random() < 0.7;
      if (finish) {
        st.patchAgent(agent.id, { status: 'success', action: 'wrapped up', station: 'desk' });
        st.pushLine(agent.id, { text: rand(DONE_LINES), kind: 'out' });
        setTimeout(() => {
          const s2 = useStore.getState();
          const a2 = s2.agents.find((x) => x.id === agent.id);
          if (a2 && a2.status === 'success') {
            s2.patchAgent(a2.id, { status: 'idle', action: 'at desk', station: 'desk' });
          }
        }, between(1600, 2600));
      } else {
        // Blocked: needs the human.
        st.patchAgent(agent.id, { status: 'blocked', action: 'waiting on you', station: 'desk' });
        st.pushLine(agent.id, { text: '! needs your input', kind: 'err' });
        st.addAsk({
          agent: agent.name,
          character: agent.character,
          q: rand([
            `Can I ${rand(['ship the fix', 'raise the spend cap', 'delete the stale branch', 'ping the customer'])}?`,
            `Scope check: should I ${rand(['include the mobile layout', 'also cover the edge case', 'wait for review'])}?`
          ]),
          options: ['Go ahead', 'Not yet — show me first', 'Let’s discuss'],
          recommended: 0
        });
        setTimeout(() => {
          const s2 = useStore.getState();
          const a2 = s2.agents.find((x) => x.id === agent.id);
          if (a2 && a2.status === 'blocked') {
            s2.patchAgent(a2.id, { status: 'idle', action: 'at desk', station: 'desk' });
          }
        }, between(9000, 15000));
      }
      break;
    }
    case 'success':
      st.patchAgent(agent.id, { status: 'idle', action: 'at desk', station: 'desk' });
      break;
    case 'waiting':
    case 'blocked':
      break;
  }
}

function progressTasks() {
  const st = useStore.getState();
  if (st.tasks.length === 0) return;
  const task = rand(st.tasks);

  const move = (from: Task['status'], to: Task['status']) => {
    if (task.status !== from) return false;
    const agents = st.agents;
    const assignee = task.assignee ?? rand(agents)?.name;
    st.patchTask(task.id, { status: to, assignee });
    if (to === 'doing') st.logActivity(`${assignee} picked up “${task.title}”`, 'task');
    if (to === 'done') {
      st.logActivity(`“${task.title}” done`, 'task');
      st.toast(`“${task.title}” ${'done'}`, 'success');
      st.addMemory({
        title: task.title,
        body: task.description ?? 'Completed by the office. Details live with the task.',
        tags: ['task'],
        agent: assignee ?? 'Michael'
      });
      setTimeout(() => {
        const s2 = useStore.getState();
        if (s2.tasks.find((x) => x.id === task.id)?.status === 'done') {
          s2.removeTask(task.id);
        }
      }, 25000);
    }
    return true;
  };

  if (move('todo', 'doing')) return;
  if (move('doing', 'blocked')) {
    // Pair the block with an ask on the card.
    const askQ = `Blocked: ${rand(['permission', 'missing key', 'unclear scope'])} on “${task.title}”. What now?`;
    st.patchTask(task.id, {
      ask: { q: askQ, options: ['Unblock it', 'Reassign', 'Drop it'], recommended: 0 }
    });
    st.addAsk({
      agent: task.assignee ?? 'Michael',
      character: 'michael',
      q: askQ,
      options: ['Unblock it', 'Reassign', 'Drop it'],
      recommended: 0
    });
    return;
  }
  if (move('blocked', 'doing')) return;
  if (move('doing', 'done')) return;

  // Nothing applicable — refresh the pool.
  if (st.tasks.length < 6) st.addTask(rand(SEED_TASKS));
}

function remember() {
  const st = useStore.getState();
  if (st.agents.length === 0) return;
  const agent = rand(st.agents);
  st.addMemory({
    title: rand(['Decision', 'Preference', 'Constraint', 'Finding']).toUpperCase() + ': ' + rand(['layout', 'spend', 'voice', 'deadlines', 'stack']),
    body: rand([
      'Keep the bottom nav to five items — anything more and the thumb misses.',
      'Human answers beat re-prompting: one ask, then wait.',
      'Token caps per agent; the circuit breaker trips at 3× the rolling average.',
      'Assets freeze a week before launch; copy can move until the end.'
    ]),
    tags: rand([['office'], ['design'], ['ops'], ['plan']]),
    agent: agent.name
  });
}

function maybeAsk() {
  const st = useStore.getState();
  if (st.asks.length >= 4 || st.agents.length === 0) return;
  const agent = rand(st.agents);
  if (agent.status === 'blocked') return;
  st.addAsk({
    agent: agent.name,
    character: agent.character,
    q: rand([
      'Which brief should I prioritize this afternoon?',
      'Can I spend on the paid API for this run?',
      'Do you want the summary in the thread or as a file?'
    ]),
    options: ['Your call', 'Let’s decide together', 'Hold off'],
    recommended: 0
  });
}
