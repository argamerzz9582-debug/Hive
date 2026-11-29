import { useState } from 'react';
import { PixelButton } from '@/components/PixelButton';
import { SpritePortrait } from '@/components/SpritePortrait';
import { useStore, type Task, type TaskStatus } from '@/store/store';
import { getClient } from '@/api/sync';
import { en } from '@/i18n/strings';

type BoardTab = 'tasks' | 'ask' | 'activity';

const COLS: Array<{ key: TaskStatus; label: string }> = [
  { key: 'todo', label: en.board.todo },
  { key: 'doing', label: en.board.doing },
  { key: 'blocked', label: en.board.blocked },
  { key: 'done', label: en.board.done }
];

/** COMMAND CENTER — kanban, Ask me, activity. The board you carry. */
export function BoardScreen() {
  const [tab, setTab] = useState<BoardTab>('tasks');
  const tasks = useStore((s) => s.tasks);
  const asks = useStore((s) => s.asks);
  const activity = useStore((s) => s.activity);
  const addTask = useStore((s) => s.addTask);
  const patchTask = useStore((s) => s.patchTask);
  const answerAsk = useStore((s) => s.answerAsk);
  const dismissAsk = useStore((s) => s.dismissAsk);
  const agents = useStore((s) => s.agents);
  const toast = useStore((s) => s.toast);
  const [newOpen, setNewOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [goal, setGoal] = useState('');
  const [goalBusy, setGoalBusy] = useState(false);
  const connStatus = useStore((s) => s.connStatus);

  const askCount = asks.length;
  const online = connStatus === 'online' && getClient() !== null;

  const submitGoal = () => {
    const g = goal.trim();
    if (!g || goalBusy) return;
    setGoalBusy(true);
    void getClient()!
      .submitGoal(g)
      .then((res) => {
        toast(
          `Michael planned ${res.tasks.length} task(s)` +
            (res.unassigned.length ? ` · ${res.unassigned.length} unassigned` : ''),
          'success'
        );
        setGoal('');
      })
      .catch((err) => toast((err as Error).message, 'warn'))
      .finally(() => setGoalBusy(false));
  };

  const submitTask = () => {
    const t = title.trim();
    if (!t) return;
    addTask({ title: t, priority: 1, assignee: undefined });
    setTitle('');
    setNewOpen(false);
    toast('task added', 'success');
  };

  const answer = (askId: string, text: string) => {
    answerAsk(askId, text);
    toast('answered', 'success');
    // Unblock any card carrying the same question.
    const ask = asks.find((a) => a.id === askId);
    if (ask) {
      for (const t of tasks) {
        if (t.ask && t.ask.q === ask.q && t.status === 'blocked') {
          patchTask(t.id, { status: 'doing', ask: { ...t.ask, a: text } });
        }
      }
    }
  };

  return (
    <div className="screen">
      <header className="screen-head">
        <h1 className="screen-title">{en.board.title}</h1>
        <PixelButton size="sm" onClick={() => setNewOpen((v) => !v)}>
          + {en.board.newTask}
        </PixelButton>
      </header>

      {newOpen && (
        <div className="new-task-row">
          <input
            className="text-input"
            value={title}
            placeholder="What should the office do?"
            onChange={(e) => setTitle(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') submitTask();
            }}
            enterKeyHint="go"
            autoFocus
          />
          <PixelButton size="md" onClick={submitTask} disabled={!title.trim()}>
            ADD
          </PixelButton>
        </div>
      )}

      {online && (
        <div className="michael-bar">
          <input
            className="text-input"
            value={goal}
            placeholder="Give Michael a goal — he plans and assigns…"
            onChange={(e) => setGoal(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') submitGoal();
            }}
            enterKeyHint="go"
          />
          <PixelButton size="md" onClick={submitGoal} disabled={goalBusy || !goal.trim()}>
            {goalBusy ? '…' : 'PLAN'}
          </PixelButton>
        </div>
      )}

      <div className="tab-bar" role="tablist">
        <button
          type="button"
          className={`tab${tab === 'tasks' ? ' on' : ''}`}
          onClick={() => setTab('tasks')}
        >
          {en.board.tasks}
        </button>
        <button
          type="button"
          className={`tab${tab === 'ask' ? ' on' : ''}`}
          onClick={() => setTab('ask')}
        >
          {en.board.ask}
          {askCount > 0 && <span className="tab-count">{askCount}</span>}
        </button>
        <button
          type="button"
          className={`tab${tab === 'activity' ? ' on' : ''}`}
          onClick={() => setTab('activity')}
        >
          {en.board.activity}
        </button>
      </div>

      {tab === 'tasks' && (
        <div className="kanban" role="list">
          {tasks.length === 0 && <div className="empty-state">{en.board.emptyTasks}</div>}
          {COLS.map((col) => {
            const items = tasks.filter((t) => t.status === col.key);
            if (items.length === 0 && col.key !== 'todo' && col.key !== 'doing') return null;
            return (
              <section className="kanban-col" key={col.key} aria-label={col.label}>
                <h2 className="kanban-head">
                  {col.label} <span className="kanban-count">{items.length}</span>
                </h2>
                {items.length === 0 && <div className="kanban-empty">—</div>}
                {items.map((t) => (
                  <TaskCard key={t.id} task={t} onAdvance={() => advance(t, patchTask)} />
                ))}
              </section>
            );
          })}
        </div>
      )}

      {tab === 'ask' && (
        <div className="ask-list">
          {asks.length === 0 && <div className="empty-state">{en.board.emptyAsk}</div>}
          {asks.map((a) => (
            <article key={a.id} className="ask-card">
              <header className="ask-head">
                <SpritePortrait character={a.character} size={28} background="var(--cth-cream-200)" />
                <b>{a.agent}</b>
                <span className="ask-time">
                  {new Date(a.createdAt).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' })}
                </span>
              </header>
              <p className="ask-q">{a.q}</p>
              <div className="ask-options">
                {(a.options ?? ['Got it', 'Later']).map((opt, i) => (
                  <PixelButton
                    key={opt}
                    size="sm"
                    variant={i === a.recommended ? 'primary' : 'secondary'}
                    onClick={() => answer(a.id, opt)}
                  >
                    {i === a.recommended ? `★ ${opt}` : opt}
                  </PixelButton>
                ))}
              </div>
              <div className="ask-foot">
                <PixelButton size="sm" variant="ghost" onClick={() => dismissAsk(a.id)}>
                  {en.board.dismiss}
                </PixelButton>
              </div>
            </article>
          ))}
        </div>
      )}

      {tab === 'activity' && (
        <div className="activity-list">
          {activity.length === 0 && <div className="empty-inline">Nothing yet.</div>}
          {activity.map((a) => (
            <div key={a.id} className={`activity-row kind-${a.kind}`}>
              <span className="activity-time">
                {new Date(a.ts).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' })}
              </span>
              <span>{a.text}</span>
            </div>
          ))}
        </div>
      )}

      <div className="board-foot">
        {tasks.length} cards · {asks.length} waiting on you
      </div>
    </div>
  );
}

function advance(t: Task, patchTask: (id: string, p: Partial<Task>) => void) {
  const order: TaskStatus[] = ['todo', 'doing', 'done'];
  if (t.status === 'blocked') {
    patchTask(t.id, { status: 'doing' });
    return;
  }
  const i = order.indexOf(t.status);
  if (i >= 0 && i < order.length - 1) patchTask(t.id, { status: order[i + 1] });
}

function TaskCard({ task, onAdvance }: { task: Task; onAdvance: () => void }) {
  return (
    <article className="task-card" role="listitem">
      <div className="task-title">{task.title}</div>
      {task.description && <div className="memory-body" style={{ margin: 0, fontSize: 12 }}>{task.description}</div>}
      {task.ask && !task.ask.a && !task.ask.dismissed && (
        <div className="task-ask">? {task.ask.q}</div>
      )}
      <div className="task-meta">
        <span className="task-prio">
          {en.board.priority}
          {task.priority}
        </span>
        <span>{task.assignee ?? en.board.unassigned}</span>
      </div>
      {task.status !== 'done' && (
        <button type="button" className="task-advance" onClick={onAdvance}>
          {task.status === 'todo' ? 'PICK UP →' : task.status === 'blocked' ? 'UNBLOCK →' : 'MARK DONE →'}
        </button>
      )}
    </article>
  );
}
