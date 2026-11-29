/** English copy — the voice of Munder Difflin: short, human, 90s-manual.
 *  A compact subset of the desktop app's locale, restated for mobile. */
export const en = {
  app: {
    title: 'Munder Difflin',
    tagline: 'Office of Agents',
    subtitle: 'Coolest app to use agents — on Android.'
  },
  nav: {
    floor: 'Floor',
    team: 'Team',
    board: 'Board',
    memory: 'Memory',
    settings: 'Settings'
  },
  floor: {
    title: 'THE OFFICE',
    empty: 'No agents on the floor yet.',
    hint: 'Drag to look around · tap an agent',
    fit: 'FIT',
    zoomIn: '+',
    zoomOut: '−',
    youAreGod: 'You are the boss. Michael runs the floor.'
  },
  team: {
    title: 'THE TEAM',
    empty: 'The office is empty. Hire your first agent.',
    hire: 'HIRE AGENT',
    tokens: 'tokens',
    atDesk: 'at desk',
    engine: 'engine',
    model: 'model',
    role: 'role'
  },
  agent: {
    terminal: 'TERMINAL',
    activity: 'ACTIVITY',
    send: 'Say something…',
    sendHint: 'Queue a message for this agent',
    restart: 'Restart',
    fire: 'Let go',
    stop: 'Stop',
    blocked: 'Needs you',
    queued: 'queued',
    sent: 'sent'
  },
  board: {
    title: 'COMMAND CENTER',
    tasks: 'TASKS',
    ask: 'ASK ME',
    activity: 'ACTIVITY',
    todo: 'TO DO',
    doing: 'DOING',
    blocked: 'BLOCKED',
    done: 'DONE',
    emptyTasks: 'Nothing on the board yet.',
    emptyAsk: 'Nothing needs you. Nice.',
    newTask: 'NEW TASK',
    assign: 'assign',
    unassigned: 'unassigned',
    answer: 'Answer',
    dismiss: 'Later',
    advised: 'Suggested',
    priority: 'P'
  },
  memory: {
    title: 'SHARED MEMORY',
    search: 'Search the hive…',
    empty: 'Nothing remembered yet.',
    by: 'by',
    entries: 'entries'
  },
  settings: {
    title: 'SETTINGS',
    appearance: 'APPEARANCE',
    theme: 'Theme',
    light: 'Light',
    dark: 'Dark',
    season: 'Season',
    seasonNone: 'Plain',
    seasonHalloween: 'Halloween',
    engines: 'ENGINES',
    enginesSub: 'Prerequisites — each engine and whether it is ready',
    ready: 'READY',
    missing: 'MISSING',
    keys: 'KEYS & MODELS',
    keysSub: 'Save a key once, give it to the agents that need it',
    about: 'ABOUT',
    hive: 'Office name',
    version: 'Version',
    credits: 'Credits & licenses',
    offline: 'Local-first. Your office lives on this device.',
    language: 'Language',
    english: 'English'
  },
  onboarding: {
    welcome: 'WELCOME TO THE OFFICE',
    body: 'Hire agents, give them roles, and hand them work in plain words. Michael takes it from there.',
    nameQ: 'What should we call your office?',
    namePlaceholder: 'e.g. Dunder Mifflin',
    start: 'CLOCK IN',
    skip: 'Take the tour'
  },
  addAgent: {
    title: 'HIRE AGENT',
    name: 'Name',
    namePh: 'e.g. Dwight',
    role: 'Role',
    engine: 'Engine',
    model: 'Model',
    character: 'Face',
    hire: 'HIRE',
    cancel: 'Cancel',
    templates: 'Briefing templates',
    roles: [
      'Researcher', 'Writer', 'Analyst', 'Planner',
      'Support', 'Operations', 'Engineer', 'Designer',
      'Reviewer', 'Scribe', 'Growth', 'Finance'
    ]
  },
  toast: {
    hired: 'hired',
    taskDone: 'task done',
    askNew: 'needs your answer',
    offline: 'Offline — showing the last known floor'
  },
  status: {
    idle: 'idle',
    thinking: 'thinking',
    working: 'working',
    waiting: 'waiting',
    blocked: 'blocked',
    success: 'done'
  }
} as const;

export type Strings = typeof en;
