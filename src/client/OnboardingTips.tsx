import { useEffect, useState, type ReactNode } from 'react';
import { Icon } from './components';
import { readPreference, tipsProgressKey, writePreference } from './preferences';
import type { Bindings } from './task-shortcuts';

interface Tip {
  title: string;
  text: ReactNode;
}

/** Keys as shown in a tip: `h j k l`, or null when every one of them is turned off. */
function Keys({ keys }: { keys: (string | null)[] }) {
  const shown = keys.filter((key): key is string => Boolean(key));
  return (
    <>
      {shown.map((key, index) => (
        <span key={key}>
          {index > 0 && ' '}
          <kbd>{key}</kbd>
        </span>
      ))}
    </>
  );
}

/**
 * The board tips, with this person's own keys. The first points to the full help; the others
 * introduce the most important keys and features, one at a time.
 */
export function tipsFor(bindings: Bindings): Tip[] {
  const { left, down, up, right, add, advance, help } = bindings;
  const moves = [bindings.moveLeft, bindings.moveDown, bindings.moveUp, bindings.moveRight];
  const focus = [left, down, up, right];
  const letters = focus.every(Boolean) ? (
    <>
      <Keys keys={focus} /> or the arrow keys
    </>
  ) : (
    'the arrow keys'
  );
  return [
    {
      title: 'Help at hand',
      text: help ? (
        <>
          Press <Keys keys={[help]} /> on the board at any time to see every keyboard shortcut and
          the most important explanations.
        </>
      ) : (
        'Team → Shortcuts lists every keyboard shortcut. The next tips introduce the most important ones.'
      ),
    },
    {
      title: 'Add a task',
      text: (
        <>
          {add ? (
            <>
              Press <Keys keys={[add]} /> or +
            </>
          ) : (
            'Click +'
          )}
          , type a title, and press <kbd>Enter</kbd> to save. New tasks are assigned to you.
        </>
      ),
    },
    {
      title: 'Move around',
      text: (
        <>
          Use {letters} to move between tasks. <kbd>Enter</kbd> opens the focused task
          {moves.every(Boolean) ? (
            <>
              , and <Keys keys={moves} /> move it left, down, up, or right
            </>
          ) : advance ? (
            <>
              , and <Keys keys={[advance]} /> moves it one column to the right
            </>
          ) : null}
          .
        </>
      ),
    },
    {
      title: 'Drag and drop',
      text: (
        <>
          Drag a task from anywhere on its card; on a touch screen, press and hold first.
          Double-click a task to open it.
          {bindings.moveDown && bindings.moveUp ? (
            <>
              {' '}
              In By assignee, <Keys keys={[bindings.moveDown, bindings.moveUp]} /> also move a task
              into the next person&rsquo;s row.
            </>
          ) : null}
        </>
      ),
    },
    {
      title: 'Team and offline',
      text: 'By assignee shows one row per person. Boards you have opened work offline; the status at the top right shows when changes are synced.',
    },
  ];
}

function TipSequence({
  userId,
  bindings,
  onDismiss,
}: {
  userId: string;
  bindings: Bindings;
  onDismiss: () => void;
}) {
  const tips = tipsFor(bindings);
  const count = tips.length;
  const [step, setStep] = useState(() => {
    const seen = Number(readPreference(tipsProgressKey(userId), '0'));
    return Number.isInteger(seen) && seen >= 0 ? Math.min(seen, count) : 0;
  });
  useEffect(() => {
    // Record display, not just dismissal: a reload or board switch never repeats a tip. A tip
    // counts once it has been on screen for a moment; one that only flashed up while the
    // board was changing is shown again.
    const timer = setTimeout(() => {
      const seen = Number(readPreference(tipsProgressKey(userId), '0')) || 0;
      writePreference(tipsProgressKey(userId), String(Math.max(seen, Math.min(step + 1, count))));
    }, 1000);
    return () => clearTimeout(timer);
  }, [step, userId, count]);
  const tip = tips[step];
  if (!tip) return null;
  function dismiss() {
    onDismiss();
    setStep(count);
  }
  return (
    <aside className="onboarding-tip" aria-label="Board tip">
      <header>
        <strong>{tip.title}</strong>
        <button className="icon-button" aria-label="Dismiss tips" onClick={dismiss}>
          <Icon name="close" />
        </button>
      </header>
      <p>{tip.text}</p>
      <footer>
        <small>
          {step + 1} / {count}
        </small>
        <button
          className="text-button"
          onClick={() => (step === count - 1 ? dismiss() : setStep(step + 1))}
        >
          {step === count - 1 ? 'Got it' : 'Next tip'}
        </button>
      </footer>
    </aside>
  );
}

export function OnboardingTips({
  userId,
  boardId,
  paused,
  allowed,
  bindings,
  onDismiss,
}: {
  userId: string;
  boardId: string;
  /** The account's keyboard shortcuts, which the tips show. */
  bindings: Bindings;
  paused: boolean;
  allowed: boolean;
  onDismiss: () => void;
}) {
  return allowed && !paused ? (
    <TipSequence
      key={`${userId}:${boardId}`}
      userId={userId}
      bindings={bindings}
      onDismiss={onDismiss}
    />
  ) : null;
}
