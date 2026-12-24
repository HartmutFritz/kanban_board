import { useEffect, useRef } from 'react';

/**
 * One scheduler for all background synchronization. Instead of each feature adding its own
 * online/visibility listeners and timers, features register a task here. Every task runs when
 * the app comes back (reconnects, becomes visible, regains focus, or is restored from the
 * back/forward cache), and periodically while the page is visible and online.
 *
 * Tasks guard their own concurrency; the scheduler only decides when to start them.
 */
interface Task {
  run: () => unknown;
  every?: number;
  lastStart: number;
}

const tasks = new Set<Task>();
const TICK = 1_000;
// Resume signals often arrive together (focus, visibilitychange, pageshow), so they are
// collected briefly and answered with a single run of each task.
const COALESCE = 50;
let tick: ReturnType<typeof setInterval> | undefined;
let pendingResume: ReturnType<typeof setTimeout> | undefined;

function start(task: Task) {
  task.lastStart = Date.now();
  // A task's own errors are its responsibility; one failing task must not stop the others.
  void Promise.resolve()
    .then(task.run)
    .catch(() => {});
}

function resumed() {
  if (pendingResume !== undefined) return;
  pendingResume = setTimeout(() => {
    pendingResume = undefined;
    if (!navigator.onLine) return;
    for (const task of tasks) start(task);
  }, COALESCE);
}

function visibilityChanged() {
  if (!document.hidden) resumed();
}

function periodic() {
  if (document.hidden || !navigator.onLine) return;
  const now = Date.now();
  for (const task of tasks) if (task.every && now - task.lastStart >= task.every) start(task);
}

function attach() {
  window.addEventListener('online', resumed);
  window.addEventListener('pageshow', resumed);
  window.addEventListener('focus', resumed);
  document.addEventListener('visibilitychange', visibilityChanged);
  tick = setInterval(periodic, TICK);
}

function detach() {
  window.removeEventListener('online', resumed);
  window.removeEventListener('pageshow', resumed);
  window.removeEventListener('focus', resumed);
  document.removeEventListener('visibilitychange', visibilityChanged);
  clearInterval(tick);
  clearTimeout(pendingResume);
  tick = pendingResume = undefined;
}

/**
 * Runs `run` whenever the app resumes, and every `every` milliseconds while it is visible and
 * online (counted from the task's last start). It does not run on registration; callers start
 * their first run themselves. Returns a function that unregisters the task.
 */
export function onResume(run: () => unknown, every?: number): () => void {
  const task: Task = { run, every, lastStart: Date.now() };
  tasks.add(task);
  if (tasks.size === 1) attach();
  return () => {
    if (tasks.delete(task) && tasks.size === 0) detach();
  };
}

/** `onResume` for components. The latest `run` is used without re-registering. */
export function useResume(run: (() => unknown) | undefined, every?: number) {
  const latest = useRef(run);
  useEffect(() => {
    latest.current = run;
  }, [run]);
  useEffect(() => onResume(() => latest.current?.(), every), [every]);
}
