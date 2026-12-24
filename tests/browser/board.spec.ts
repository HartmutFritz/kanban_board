import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';

async function register(page: Page, name: string) {
  const email = `${randomUUID()}@example.com`;
  await page.goto('/');
  await page.getByRole('button', { name: 'Create an account' }).click();
  await page.getByLabel('Your name').fill(name);
  await page.getByLabel('Email address').fill(email);
  await page.getByLabel('Password', { exact: true }).fill('a-long-test-password');
  await page.getByLabel('Repeat password').fill('a-long-test-passwort');
  await page.getByRole('button', { name: 'Create account', exact: true }).click();
  // A typo in the repeated password is caught before anything is sent.
  await expect(page.getByRole('alert')).toHaveText('The passwords do not match.');
  await page.getByLabel('Repeat password').fill('a-long-test-password');
  await page.getByRole('button', { name: 'Create account', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Create your first board' })).toBeVisible();
  return email;
}
async function newBoard(page: Page) {
  await page.getByRole('button', { name: 'Create your first board' }).click();
  await page.getByLabel('Board name').fill('Launch plan');
  await page.getByRole('button', { name: 'Create board', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Launch plan' })).toBeVisible();
}
async function newTask(page: Page, title: string) {
  await page.getByRole('button', { name: 'Add task to Backlog' }).click();
  await page.getByLabel('Title', { exact: true }).fill(title);
  await page.getByRole('button', { name: 'Create task', exact: true }).click();
  await expect(page.getByRole('button', { name: title, exact: true })).toBeVisible();
}

/** Waits for the account's preferences to be saved with a change to `field`. */
function savedPreference(page: Page, field: string) {
  return page.waitForResponse(
    (response) =>
      response.url().endsWith('/api/me/preferences') &&
      response.request().method() === 'POST' &&
      response.ok() &&
      field in ((response.request().postDataJSON() as object | null) ?? {}),
  );
}

function appliedOperation(page: Page) {
  return page.waitForResponse(
    async (response) =>
      response.url().endsWith('/operations/batch') &&
      response.request().method() === 'POST' &&
      response.ok() &&
      ((await response.json()) as { receipts: { status: string }[] }).receipts.some(
        (receipt) => receipt.status === 'applied',
      ),
  );
}

test('installs the offline shell, survives an offline reload, and synchronizes queued edits', async ({
  page,
  context,
}) => {
  await register(page, 'Alex');
  await newBoard(page);
  const created = appliedOperation(page);
  await newTask(page, 'Write release notes');
  await created;
  await expect(page.getByText('All changes synced', { exact: true })).toBeVisible();
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller)
      await new Promise<void>((resolve) =>
        navigator.serviceWorker.addEventListener('controllerchange', () => resolve(), {
          once: true,
        }),
      );
  });
  await context.setOffline(true);
  await page.getByRole('button', { name: 'Write release notes', exact: true }).dblclick();
  await page.getByLabel('Title', { exact: true }).fill('Release notes, edited offline');
  await page
    .getByRole('combobox', { name: 'Status', exact: true })
    .selectOption({ label: 'Doing' });
  await page.getByRole('button', { name: 'Save changes' }).click();
  await newTask(page, 'Another offline task');
  await page.reload();
  await expect(
    page.getByRole('button', { name: 'Release notes, edited offline', exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Another offline task', exact: true }),
  ).toBeVisible();
  await expect(page.getByText('Working offline', { exact: true })).toBeVisible();
  await context.setOffline(false);
  await expect(page.getByText('All changes synced', { exact: true })).toBeVisible({
    timeout: 20_000,
  });
  const boards = (await (await context.request.get('/api/boards')).json()) as { id: string }[];
  const board = (await (await context.request.get(`/api/boards/${boards[0]!.id}`)).json()) as {
    tasks: { title: string; columnId: string }[];
    columns: { id: string; name: string }[];
  };
  expect(board.tasks.map((task) => task.title).sort()).toEqual([
    'Another offline task',
    'Release notes, edited offline',
  ]);
  expect(board.tasks.find((task) => task.title === 'Release notes, edited offline')?.columnId).toBe(
    board.columns.find((column) => column.name === 'Doing')?.id,
  );
});

test('shares a board, drags a task into an assignee swimlane, and resolves competing edits', async ({
  page,
  browser,
}) => {
  await register(page, 'Alice');
  await newBoard(page);
  const created = appliedOperation(page);
  await newTask(page, 'Prepare launch');
  await created;
  const bobContext = await browser.newContext();
  const bob = await bobContext.newPage();
  const email = await register(bob, 'Bob');
  await page.getByRole('button', { name: 'Team · 1' }).click();
  await page.getByLabel('Email address').fill(email);
  await page.getByRole('button', { name: 'Add member', exact: true }).click();
  await expect(page.getByText('Member added.', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: 'Close dialog' }).click();
  await bob.getByRole('button', { name: 'Refresh boards' }).click();
  await expect(bob.getByRole('button', { name: 'Prepare launch', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'By assignee' }).click();
  const bobLane = page
    .locator('.lane-row')
    .filter({ has: page.locator('.lane-label').getByText('Bob', { exact: true }) });
  const doingCell = bobLane.locator('.board-cell').nth(1);
  const taskTitle = page
    .getByRole('button', { name: 'Prepare launch', exact: true })
    .locator('.task-title');
  await taskTitle.scrollIntoViewIfNeeded();
  const source = await taskTitle.boundingBox();
  const destination = await doingCell.boundingBox();
  if (!source || !destination) throw new Error('Drag targets are missing');
  await page.mouse.move(source.x + source.width / 2, source.y + source.height / 2);
  await page.mouse.down();
  await page.mouse.move(destination.x + destination.width / 2, destination.y + 80, { steps: 20 });
  const moved = appliedOperation(page);
  await page.mouse.up();
  await moved;
  await expect(
    doingCell.getByRole('button', { name: 'Prepare launch', exact: true }),
  ).toBeVisible();
  await expect(page.getByText('All changes synced', { exact: true })).toBeVisible();
  await bob.reload();
  await expect(bob.getByRole('button', { name: 'Prepare launch', exact: true })).toBeVisible();
  await bobContext.setOffline(true);
  await bob.getByRole('button', { name: 'Prepare launch', exact: true }).dblclick();
  await bob.getByLabel('Title', { exact: true }).fill('Bob’s offline proposal');
  await bob.getByRole('button', { name: 'Save changes' }).click();
  await page.getByRole('button', { name: 'Prepare launch', exact: true }).dblclick();
  await page.getByLabel('Title', { exact: true }).fill('Alice’s published title');
  const published = appliedOperation(page);
  await page.getByRole('button', { name: 'Save changes' }).click();
  await published;
  await expect(page.getByText('All changes synced', { exact: true })).toBeVisible();
  await bobContext.setOffline(false);
  await bob.getByRole('button', { name: '1 saved change to review' }).click();
  await expect(bob.locator('.saved-change pre')).toContainText('Bob’s offline proposal');
  await expect(
    bob.getByRole('button', { name: 'Alice’s published title', exact: true }),
  ).toBeVisible();
  const reapplied = appliedOperation(bob);
  await bob.getByRole('button', { name: 'Apply my change to latest version' }).click();
  await reapplied;
  await expect(bob.getByText('All changes synced', { exact: true })).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Bob’s offline proposal', exact: true }),
  ).toBeVisible({ timeout: 15_000 });
  await bobContext.close();
});

test('persists appearance and collapsed navigation, with settings accessible on mobile', async ({
  page,
  context,
}) => {
  await register(page, 'Casey');
  await newBoard(page);
  await page.getByRole('button', { name: 'Dismiss tips' }).click();
  await page.getByRole('button', { name: 'Add task to Backlog' }).click();
  await page.getByLabel('Title', { exact: true }).fill('Assigned work');
  await page
    .getByRole('combobox', { name: 'Assignee', exact: true })
    .selectOption({ label: 'Casey' });
  await page.getByRole('button', { name: 'Create task', exact: true }).click();
  const assignedCard = page.getByRole('button', { name: 'Assigned work', exact: true });
  await expect(assignedCard.locator('footer')).toContainText('Casey');
  await page.getByRole('button', { name: 'By assignee', exact: true }).click();
  await expect(assignedCard.locator('footer')).toHaveCount(0);
  await expect(page.locator('.lane-label').getByText('Casey', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('radio', { name: 'Dark', exact: true }).check();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');

  const otherTab = await context.newPage();
  await otherTab.goto('/');
  await expect(otherTab.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.getByRole('radio', { name: 'Light', exact: true }).check();
  await expect(otherTab.locator('html')).toHaveAttribute('data-theme', 'light');
  await otherTab.close();
  await page.getByRole('radio', { name: 'Dark', exact: true }).check();
  await page.getByRole('button', { name: 'Close dialog' }).click();
  await page.getByRole('button', { name: 'Collapse sidebar' }).click();
  await page.reload();
  await expect(page.getByRole('button', { name: 'Expand sidebar' })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  // Swimlane cards leave the assignee out: the lane names them.
  await expect(assignedCard.locator('footer')).toHaveCount(0);
  await expect(
    page
      .getByRole('navigation', { name: 'Workspaces' })
      .getByRole('button', { name: 'Launch plan', exact: true }),
  ).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Expand sidebar' }).click();
  await expect(page.getByRole('button', { name: 'Close sidebar', exact: true })).toBeVisible();
  await page
    .getByRole('navigation', { name: 'Workspaces' })
    .getByRole('button', { name: 'Launch plan', exact: true })
    .click();
  await expect(page.getByRole('button', { name: 'Expand sidebar' })).toBeVisible();
  await page.getByRole('button', { name: 'Settings', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog', { name: 'Settings', exact: true })).toBeVisible();
  await page.getByRole('radio', { name: 'Light', exact: true }).check();
  await page.getByRole('button', { name: 'Close dialog' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await expect(assignedCard.locator('footer')).toHaveCount(0);
  await page.getByRole('button', { name: 'Board', exact: true }).click();
  await expect(assignedCard.locator('footer')).toContainText('Casey');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('drags from every part of a task and opens details only on double-click or Enter', async ({
  page,
}) => {
  await register(page, 'Elliot');
  await newBoard(page);
  await page.getByRole('button', { name: 'Dismiss tips' }).click();
  await page.getByRole('button', { name: 'Add task to Backlog' }).click();
  await page.getByLabel('Title', { exact: true }).fill('Move the whole card');
  await page.getByLabel('Description', { exact: true }).fill('Drag this description too.');
  await page
    .getByRole('combobox', { name: 'Assignee', exact: true })
    .selectOption({ label: 'Elliot' });
  const created = appliedOperation(page);
  await page.getByRole('button', { name: 'Create task', exact: true }).click();
  await created;

  const card = page.getByRole('button', { name: 'Move the whole card', exact: true });
  await card.locator('.task-title').click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await card.locator('.task-description').click();
  await expect(page.getByRole('dialog')).toHaveCount(0);

  const surfaces = ['.task-title', '.task-description', '.avatar', null];
  for (const [index, surface] of surfaces.entries()) {
    await expect(page.locator('.drag-preview')).toHaveCount(0);
    const start = surface ? card.locator(surface) : card;
    await start.scrollIntoViewIfNeeded();
    const source = await start.boundingBox();
    const destination = page.locator('.board-cell').nth((index + 1) % 4);
    const target = await destination.boundingBox();
    if (!source || !target) throw new Error('Drag targets are missing');
    await page.mouse.move(
      source.x + (surface ? source.width / 2 : 3),
      source.y + (surface ? source.height / 2 : 3),
    );
    await page.mouse.down();
    await page.mouse.move(target.x + target.width / 2, target.y + 80, { steps: 20 });
    const moved = appliedOperation(page);
    await page.mouse.up();
    await moved;
    await expect(
      destination.getByRole('button', { name: 'Move the whole card', exact: true }),
    ).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
  }

  await card.locator('footer').dblclick();
  await expect(page.getByRole('dialog', { name: 'Task details' })).toBeVisible();
  await page.getByRole('button', { name: 'Close dialog' }).click();
  await card.press('Enter');
  await expect(page.getByRole('dialog', { name: 'Task details' })).toBeVisible();
  await page.getByRole('button', { name: 'Close dialog' }).click();
  // Space does not pick up a task: moving is for H/J/K/L.
  await card.press('Space');
  await expect(card).not.toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.drag-preview')).toHaveCount(0);
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('shows each of the five tips once, and none after the last is dismissed', async ({ page }) => {
  await register(page, 'Dana');
  await newBoard(page);
  const tip = page.getByRole('complementary', { name: 'Board tip' });
  await expect(tip).toContainText('1 / 5');
  // The first tip points to the full help.
  await expect(tip).toContainText('Press ? on the board at any time');
  // A tip that was shown for a moment is not repeated, on a reload or on another board.
  const seen = () =>
    page.evaluate(
      () =>
        Object.entries(localStorage).find(([key]) => key.startsWith('teamboard:tips-seen:'))?.[1],
    );
  await expect.poll(seen).toBe('1');
  await page.reload();
  await expect(tip).toContainText('2 / 5');
  await expect(tip.locator('kbd').first()).toHaveText('q');
  await expect.poll(seen).toBe('2');
  await page.getByRole('button', { name: 'New board', exact: true }).click();
  await page.getByLabel('Board name').fill('Second project');
  await page.getByRole('button', { name: 'Create board', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Second project', exact: true })).toBeVisible();
  await expect(tip).toContainText('3 / 5');
  await tip.getByRole('button', { name: 'Next tip' }).click();
  await expect(tip).toContainText('4 / 5');
  await tip.getByRole('button', { name: 'Next tip' }).click();
  await expect(tip).toContainText('5 / 5');
  const completed = savedPreference(page, 'tipsDismissed');
  await tip.getByRole('button', { name: 'Got it' }).click();
  expect(await (await completed).json()).toMatchObject({ tipsDismissed: true });
  await expect(tip).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Second project', exact: true })).toBeVisible();
  await expect(tip).toHaveCount(0);
  await page
    .getByRole('navigation', { name: 'Workspaces' })
    .getByRole('button', { name: 'Launch plan', exact: true })
    .click();
  await expect(page.getByRole('heading', { name: 'Launch plan', exact: true })).toBeVisible();
  await expect(tip).toHaveCount(0);
  // There is nothing to turn back on.
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await expect(page.getByRole('checkbox', { name: /tips/i })).toHaveCount(0);
});

test('remembers offline tip dismissal across sign-in, boards, and fresh browsers without flashing tips', async ({
  page,
  context,
  browser,
}) => {
  const email = await register(page, 'Robin');
  await newBoard(page);
  await expect(page.getByRole('complementary', { name: 'Board tip' })).toBeVisible();
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller)
      await new Promise<void>((resolve) =>
        navigator.serviceWorker.addEventListener('controllerchange', () => resolve(), {
          once: true,
        }),
      );
  });
  await context.setOffline(true);
  await page.getByRole('button', { name: 'Dismiss tips' }).click();
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Launch plan', exact: true })).toBeVisible();
  await expect(page.getByRole('complementary', { name: 'Board tip' })).toHaveCount(0);
  const saved = savedPreference(page, 'tipsDismissed');
  await context.setOffline(false);
  expect(await (await saved).json()).toMatchObject({ tipsDismissed: true });

  await page.getByRole('button', { name: 'New board', exact: true }).click();
  await page.getByLabel('Board name').fill('Another workspace');
  await page.getByRole('button', { name: 'Create board', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Another workspace', exact: true })).toBeVisible();
  await expect(page.getByRole('complementary', { name: 'Board tip' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();

  const freshContext = await browser.newContext();
  try {
    await freshContext.addInitScript(() => {
      const state = window as Window & { tipsWereShown?: boolean };
      state.tipsWereShown = false;
      new MutationObserver((records) => {
        if (
          records.some((record) =>
            [...record.addedNodes].some(
              (node) =>
                node instanceof Element &&
                (node.matches('.onboarding-tip') || node.querySelector('.onboarding-tip')),
            ),
          )
        )
          state.tipsWereShown = true;
      }).observe(document, { childList: true, subtree: true });
    });
    const fresh = await freshContext.newPage();
    let releasePreferences!: () => void;
    const release = new Promise<void>((resolve) => {
      releasePreferences = resolve;
    });
    await fresh.route('**/api/me/preferences', async (route) => {
      await release;
      await route.continue();
    });
    await fresh.goto('/');
    await fresh.getByLabel('Email address').fill(email);
    await fresh.getByLabel('Password', { exact: true }).fill('a-long-test-password');
    await fresh.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(
      fresh.getByRole('heading', { name: 'Another workspace', exact: true }),
    ).toBeVisible();
    await expect(fresh.getByRole('complementary', { name: 'Board tip' })).toHaveCount(0);
    const loaded = fresh.waitForResponse(
      (response) => response.url().endsWith('/me/preferences') && response.ok(),
    );
    releasePreferences();
    expect(await (await loaded).json()).toMatchObject({ tipsDismissed: true });
    await expect(fresh.getByRole('complementary', { name: 'Board tip' })).toHaveCount(0);
    expect(
      await fresh.evaluate(() => (window as Window & { tipsWereShown?: boolean }).tipsWereShown),
    ).toBe(false);
    await fresh.reload();
    await expect(
      fresh.getByRole('heading', { name: 'Another workspace', exact: true }),
    ).toBeVisible();
    await expect(fresh.getByRole('complementary', { name: 'Board tip' })).toHaveCount(0);
  } finally {
    await freshContext.close();
  }
});

test('migrates an existing browser-only dismissal to the account', async ({ page }) => {
  await register(page, 'Morgan');
  await newBoard(page);
  const user = (await (await page.request.get('/api/auth/me')).json()) as { id: string };
  await page.evaluate((id) => {
    // A browser from before account preferences: tips seen, dismissal never saved.
    localStorage.removeItem(`teamboard:account:${id}`);
    localStorage.setItem(`teamboard:tips-seen:${id}`, '3');
    localStorage.removeItem(`teamboard:tips-dismissed:${id}`);
  }, user.id);
  const migrated = savedPreference(page, 'tipsDismissed');
  await page.reload();
  expect(await (await migrated).json()).toMatchObject({ tipsDismissed: true });
  await expect(page.getByRole('heading', { name: 'Launch plan', exact: true })).toBeVisible();
  await expect(page.getByRole('complementary', { name: 'Board tip' })).toHaveCount(0);
});

test('restores sidebar visibility and independent board views after offline reloads and a fresh sign-in', async ({
  page,
  context,
  browser,
}) => {
  const email = await register(page, 'Taylor');
  await newBoard(page);
  await page.getByRole('button', { name: 'Dismiss tips' }).click();
  const savedLanes = savedPreference(page, 'boardViews');
  await page.getByRole('button', { name: 'By assignee', exact: true }).click();
  await savedLanes;
  await page.getByRole('button', { name: 'New board', exact: true }).click();
  await page.getByLabel('Board name').fill('Alpha workspace');
  await page.getByRole('button', { name: 'Create board', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Alpha workspace', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Board', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await page
    .getByRole('navigation', { name: 'Workspaces' })
    .getByRole('button', { name: 'Launch plan', exact: true })
    .click();
  await expect(page.getByRole('button', { name: 'By assignee', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller)
      await new Promise<void>((resolve) =>
        navigator.serviceWorker.addEventListener('controllerchange', () => resolve(), {
          once: true,
        }),
      );
  });
  await context.setOffline(true);
  await page.getByRole('button', { name: 'Board', exact: true }).click();
  await page.getByRole('button', { name: 'Collapse sidebar' }).click();
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Launch plan', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Expand sidebar' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Board', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  const navigation = page.getByRole('navigation', { name: 'Workspaces' });
  await navigation.getByRole('button', { name: 'Alpha workspace', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Alpha workspace', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Board', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await page.getByRole('button', { name: 'By assignee', exact: true }).click();
  await navigation.getByRole('button', { name: 'Launch plan', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Launch plan', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Board', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  const saved = savedPreference(page, 'boardViews');
  await context.setOffline(false);
  const layout = (await (await saved).json()) as {
    sidebarCollapsed: boolean;
    boardViews: Record<string, string>;
  };
  const boards = (await (await page.request.get('/api/boards')).json()) as {
    id: string;
    name: string;
  }[];
  expect(layout).toMatchObject({
    sidebarCollapsed: true,
    boardViews: {
      [boards.find((board) => board.name === 'Launch plan')!.id]: 'board',
      [boards.find((board) => board.name === 'Alpha workspace')!.id]: 'lanes',
    },
  });

  const freshContext = await browser.newContext();
  try {
    const fresh = await freshContext.newPage();
    await fresh.goto('/');
    await fresh.getByLabel('Email address').fill(email);
    await fresh.getByLabel('Password', { exact: true }).fill('a-long-test-password');
    await fresh.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(
      fresh.getByRole('heading', { name: 'Alpha workspace', exact: true }),
    ).toBeVisible();
    await expect(fresh.getByRole('button', { name: 'Expand sidebar' })).toBeVisible();
    await expect(fresh.getByRole('button', { name: 'By assignee', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    const freshNavigation = fresh.getByRole('navigation', { name: 'Workspaces' });
    await freshNavigation.getByRole('button', { name: 'Launch plan', exact: true }).click();
    await expect(fresh.getByRole('heading', { name: 'Launch plan', exact: true })).toBeVisible();
    await expect(fresh.getByRole('button', { name: 'Board', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await freshNavigation.getByRole('button', { name: 'Alpha workspace', exact: true }).click();
    await expect(fresh.getByRole('button', { name: 'By assignee', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    const expanded = savedPreference(fresh, 'sidebarCollapsed');
    await fresh.getByRole('button', { name: 'Expand sidebar' }).click();
    expect(
      ((await (await expanded).json()) as { sidebarCollapsed: boolean }).sidebarCollapsed,
    ).toBe(false);
    await fresh.reload();
    await expect(fresh.getByRole('button', { name: 'Collapse sidebar' })).toBeVisible();
    await expect(
      fresh.getByRole('heading', { name: 'Alpha workspace', exact: true }),
    ).toBeVisible();
    await expect(fresh.getByRole('button', { name: 'By assignee', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  } finally {
    await freshContext.close();
  }
});

test('navigates with arrows and Vim keys, quick-adds, and advances focused tasks offline', async ({
  page,
  context,
}) => {
  await register(page, 'Keyboard user');
  await newBoard(page);
  await page.getByRole('button', { name: 'Dismiss tips' }).click();
  const boards = (await (await page.request.get('/api/boards')).json()) as { id: string }[];
  const boardId = boards[0]!.id;
  const initial = (await (await page.request.get(`/api/boards/${boardId}`)).json()) as {
    columns: { id: string; name: string }[];
    members: { id: string; name: string }[];
  };
  const owner = initial.members[0]!.id;
  const seeded = [
    ['Task A', 0, 'a0', owner],
    ['Task B', 0, 'a1', owner],
    ['Task C', 1, 'a0', null],
    ['Task D', 1, 'a1', null],
    ['Task Z', 3, 'Zz', null],
  ] as const;
  for (const [title, column, position, assigneeId] of seeded) {
    expect(
      (
        await page.request.post(`/api/boards/${boardId}/operations`, {
          data: {
            id: randomUUID(),
            type: 'create',
            taskId: randomUUID(),
            task: {
              title,
              description: '',
              columnId: initial.columns[column]!.id,
              assigneeId,
              position,
            },
          },
        })
      ).ok(),
    ).toBe(true);
  }
  await page.reload();
  const card = (title: string) => page.getByRole('button', { name: title, exact: true });
  // API-seeded changes arrive through the normal board polling interval.
  await expect(card('Task A')).toBeVisible({ timeout: 15_000 });
  await page.keyboard.press('j');
  await expect(card('Task A')).toBeFocused();
  await expect(card('Task A')).toHaveAttribute('aria-current', 'true');
  for (const [key, title] of [
    ['ArrowRight', 'Task C'],
    ['h', 'Task A'],
    ['j', 'Task B'],
    ['ArrowUp', 'Task A'],
    ['ArrowDown', 'Task B'],
    ['l', 'Task D'],
    ['k', 'Task C'],
    ['ArrowLeft', 'Task A'],
  ]) {
    await page.keyboard.press(key!);
    await expect(card(title!)).toBeFocused();
  }
  await page.getByRole('searchbox', { name: 'Search tasks' }).fill('Task');
  await page.keyboard.press('q');
  await page.keyboard.press('d');
  await page.keyboard.press('j');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('searchbox', { name: 'Search tasks' })).toHaveValue('Taskqdj');
  await page.getByRole('searchbox', { name: 'Search tasks' }).fill('');
  await card('Task A').click();
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller)
      await new Promise<void>((resolve) =>
        navigator.serviceWorker.addEventListener('controllerchange', () => resolve(), {
          once: true,
        }),
      );
  });
  await context.setOffline(true);
  await page.keyboard.press('d');
  await expect(
    page.locator('.board-cell').nth(1).getByRole('button', { name: 'Task A', exact: true }),
  ).toBeVisible();
  await expect(card('Task A')).toBeFocused();
  await expect(card('Task A').locator('footer')).toContainText('Keyboard user');
  await page.keyboard.press('d');
  await expect(
    page.locator('.board-cell').nth(2).getByRole('button', { name: 'Task A', exact: true }),
  ).toBeVisible();
  await expect(card('Task A')).toBeFocused();
  await page.keyboard.press('q');
  await expect(page.getByRole('dialog', { name: 'New task', exact: true })).toBeVisible();
  await expect(
    page.getByRole('combobox', { name: 'Status', exact: true }).locator('option:checked'),
  ).toHaveText('Backlog');
  await page.getByLabel('Title', { exact: true }).fill('Quick task');
  await page.getByRole('combobox', { name: 'Assignee', exact: true }).selectOption('');
  await page.getByLabel('Description', { exact: true }).pressSequentially('h j k l q d');
  await expect(page.getByRole('dialog')).toHaveCount(1);
  await page.getByRole('button', { name: 'Create task', exact: true }).click();
  await expect(card('Quick task')).toBeFocused();
  await expect(
    page.locator('.board-cell').nth(0).getByRole('button', { name: 'Quick task', exact: true }),
  ).toBeVisible();
  await card('Quick task').press('Shift+L');
  await expect(
    page.locator('.board-cell').nth(1).getByRole('button', { name: 'Quick task', exact: true }),
  ).toBeVisible();
  await expect(card('Quick task')).toBeFocused();
  await page.keyboard.press('Shift+H');
  await expect(
    page.locator('.board-cell').nth(0).getByRole('button', { name: 'Quick task', exact: true }),
  ).toBeVisible();
  await expect(card('Quick task')).toBeFocused();
  await page.getByRole('button', { name: 'By assignee', exact: true }).click();
  await card('Task A').click();
  await page.keyboard.press('q');
  await expect(page.getByRole('combobox', { name: 'Assignee', exact: true })).toHaveValue(owner);
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(card('Task A')).toBeFocused();
  await page.keyboard.press('d');
  const doneLane = page
    .locator('.lane-row')
    .filter({ has: page.locator('.lane-label').getByText('Keyboard user', { exact: true }) })
    .locator('.board-cell')
    .nth(3);
  await expect(doneLane.getByRole('button', { name: 'Task A', exact: true })).toBeVisible();
  await expect(card('Task A')).toBeFocused();
  await page.keyboard.press('d');
  await expect(doneLane.getByRole('button', { name: 'Task A', exact: true })).toBeVisible();
  await page.reload();
  await expect(doneLane.getByRole('button', { name: 'Task A', exact: true })).toBeVisible();
  await expect(page.getByText('Working offline', { exact: true })).toBeVisible();
  await page.keyboard.press('ArrowDown');
  await expect(card('Task B')).toBeFocused();
  await context.setOffline(false);
  await expect(page.getByText('All changes synced', { exact: true })).toBeVisible({
    timeout: 20_000,
  });
  const finalBoard = (await (await page.request.get(`/api/boards/${boardId}`)).json()) as {
    tasks: { title: string; columnId: string; assigneeId: string | null }[];
  };
  expect(finalBoard.tasks.find((task) => task.title === 'Task A')).toMatchObject({
    columnId: initial.columns[3]!.id,
    assigneeId: owner,
  });
  expect(finalBoard.tasks.find((task) => task.title === 'Quick task')).toMatchObject({
    columnId: initial.columns[0]!.id,
  });
});

test('renames a board, transfers ownership, and removes a deleted board from every member', async ({
  page,
  browser,
}) => {
  await register(page, 'Avery');
  await newBoard(page);
  await page.getByRole('button', { name: 'Team · 1' }).click();
  await page.getByRole('tab', { name: 'General' }).click();
  const name = page.getByLabel('Board name');
  await name.fill('Launch 2.0');
  await page.getByRole('button', { name: 'Rename', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Launch 2.0', exact: true })).toBeVisible();
  await expect(
    page
      .getByRole('navigation', { name: 'Workspaces' })
      .getByRole('button', { name: 'Launch 2.0' }),
  ).toBeVisible();

  const blakeContext = await browser.newContext();
  try {
    const blake = await blakeContext.newPage();
    const email = await register(blake, 'Blake');
    await page.getByRole('tab', { name: 'Members' }).click();
    await page.getByLabel('Email address').fill(email);
    await page.getByRole('button', { name: 'Add member', exact: true }).click();
    await expect(page.getByText('Member added.', { exact: false })).toBeVisible();

    // The owner hands the board over and becomes an ordinary member.
    await page.getByRole('button', { name: 'Make Blake the owner' }).click();
    await page.getByRole('button', { name: 'Make owner', exact: true }).click();
    const blakeRow = page.locator('.member-list li').filter({ hasText: 'Blake' });
    await expect(blakeRow.locator('.role')).toHaveText('owner');
    await expect(page.getByRole('tab', { name: 'Columns' })).toHaveCount(0);
    await page.getByRole('tab', { name: 'General' }).click();
    await expect(page.getByLabel('Board name')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Leave board' })).toBeVisible();
    await page.getByRole('button', { name: 'Close dialog' }).click();

    // The new owner deletes the board; it disappears for both of them.
    await blake.getByRole('button', { name: 'Refresh boards' }).click();
    await expect(blake.getByRole('heading', { name: 'Launch 2.0', exact: true })).toBeVisible();
    await blake.getByRole('button', { name: 'Team · 2' }).click();
    await blake.getByRole('tab', { name: 'General' }).click();
    await blake.getByRole('button', { name: 'Delete board', exact: true }).click();
    await blake.getByRole('button', { name: 'Delete board permanently' }).click();
    await expect(blake.getByRole('button', { name: 'Create your first board' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Create your first board' })).toBeVisible({
      timeout: 15_000,
    });
    // A board deleted by its owner is not a synchronization problem for the other members.
    await expect(page.getByText('Sync needs attention')).toHaveCount(0);
  } finally {
    await blakeContext.close();
  }
});

test('renames, adds, reorders, and removes columns, moving the removed column’s tasks', async ({
  page,
}) => {
  await register(page, 'Casey');
  await newBoard(page);
  const created = appliedOperation(page);
  await page.getByRole('button', { name: 'Add task to Doing' }).click();
  await page.getByLabel('Title', { exact: true }).fill('Half done');
  await page.getByRole('button', { name: 'Create task', exact: true }).click();
  await created;

  await page.getByRole('button', { name: 'Team · 1' }).click();
  await page.getByRole('tab', { name: 'Columns' }).click();
  const columns = page.getByRole('region', { name: 'Columns' });
  await columns.getByLabel('Column 3 name').fill('QA');
  await columns.getByRole('button', { name: 'Add column' }).click();
  await columns.getByLabel('Column 5 name').fill('Blocked');
  await columns.getByRole('button', { name: 'Move Blocked up' }).click();
  await columns.getByRole('button', { name: 'Remove Doing' }).click();
  await expect(columns.getByLabel('Move its 1 task to').locator('option:checked')).toHaveText(
    'Backlog',
  );
  await columns.getByRole('button', { name: 'Save columns' }).click();
  await expect(columns.getByLabel('Column 4 name')).toHaveValue('Done');
  await page.getByRole('button', { name: 'Close dialog' }).click();

  await expect(page.locator('.column-header h2')).toHaveText(['Backlog', 'QA', 'Blocked', 'Done']);
  const backlog = page.locator('.column-header').filter({ hasText: 'Backlog' });
  await expect(backlog.locator('.count')).toHaveText('1');
  await expect(page.getByRole('button', { name: 'Half done', exact: true })).toBeVisible();
  await page.reload();
  await expect(page.locator('.column-header h2')).toHaveText(['Backlog', 'QA', 'Blocked', 'Done']);
});

test('pushes teammates’ changes and new board access without reloading or polling', async ({
  page,
  browser,
}) => {
  await register(page, 'Drew');
  await newBoard(page);
  const emeryContext = await browser.newContext();
  try {
    const emery = await emeryContext.newPage();
    const live = emery.waitForResponse((response) => response.url().includes('/api/events'));
    const email = await register(emery, 'Emery');
    await live;
    // While the stream is live, polling runs once a minute (the board list every five minutes),
    // so anything that appears within a few seconds arrived by push.
    await page.getByRole('button', { name: 'Team · 1' }).click();
    await page.getByLabel('Email address').fill(email);
    await page.getByRole('button', { name: 'Add member', exact: true }).click();
    await page.getByRole('button', { name: 'Close dialog' }).click();
    await expect(emery.getByRole('heading', { name: 'Launch plan', exact: true })).toBeVisible({
      timeout: 4_000,
    });

    await newTask(emery, 'Pushed from Emery');
    await expect(page.getByRole('button', { name: 'Pushed from Emery', exact: true })).toBeVisible({
      timeout: 4_000,
    });
    await newTask(page, 'Pushed from Drew');
    await expect(emery.getByRole('button', { name: 'Pushed from Drew', exact: true })).toBeVisible({
      timeout: 4_000,
    });
  } finally {
    await emeryContext.close();
  }
});

test('invites a new person by link and an existing account by an email-bound link', async ({
  page,
  browser,
}) => {
  await register(page, 'Finley');
  await newBoard(page);
  await page.getByRole('button', { name: 'Team · 1' }).click();
  const invitations = page.getByRole('region', { name: 'Invitations' });
  await invitations.getByRole('button', { name: 'Create invite link' }).click();
  const link = await invitations.getByLabel('Invite link').inputValue();
  expect(link).toMatch(/\/invite\/[0-9a-f]{64}$/);
  await expect(invitations.getByText('Anyone with the link')).toBeVisible();

  const contexts = [await browser.newContext(), await browser.newContext()];
  try {
    // Someone without an account opens the link, registers, and lands on the board.
    const newcomer = await contexts[0]!.newPage();
    await newcomer.goto(link);
    await expect(newcomer.getByRole('heading', { name: 'Join “Launch plan”' })).toBeVisible();
    await expect(newcomer.getByText('Finley invited you.')).toBeVisible();
    await newcomer.getByLabel('Your name').fill('Gray');
    await newcomer.getByLabel('Email address').fill(`${randomUUID()}@example.com`);
    await newcomer.getByLabel('Password', { exact: true }).fill('a-long-test-password');
    await newcomer.getByLabel('Repeat password').fill('a-long-test-password');
    await newcomer.getByRole('button', { name: 'Create account and join' }).click();
    await expect(newcomer.getByRole('heading', { name: 'Launch plan', exact: true })).toBeVisible();
    expect(new URL(newcomer.url()).pathname).toBe('/');
    // The link is used up.
    await newcomer.goto(link);
    await expect(newcomer.getByRole('heading', { name: 'Invitation unavailable' })).toBeVisible();
    await newcomer.getByRole('button', { name: 'Continue to teamboard' }).click();
    await expect(newcomer.getByRole('heading', { name: 'Launch plan', exact: true })).toBeVisible();

    // An existing, signed-in account accepts a link meant for its email address.
    const member = await contexts[1]!.newPage();
    const email = await register(member, 'Harper');
    await invitations.getByLabel('Only for this email (optional)').fill(email);
    await invitations.getByRole('button', { name: 'Create invite link' }).click();
    await expect(invitations.getByText(email)).toBeVisible();
    await member.goto(await invitations.getByLabel('Invite link').inputValue());
    await expect(member.getByText('Finley invited you to this board.')).toBeVisible();
    await member.getByRole('button', { name: 'Join board' }).click();
    await expect(member.getByRole('heading', { name: 'Launch plan', exact: true })).toBeVisible();

    // The owner sees both new members; no invitation is left open.
    await expect(page.locator('.member-list li')).toHaveCount(3);
    await page.getByRole('button', { name: 'Close dialog' }).click();
    await expect(page.getByRole('button', { name: 'Team · 3' })).toBeVisible();
  } finally {
    for (const context of contexts) await context.close();
  }
});

test('manages one’s own account, and recovers another account with an admin reset link', async ({
  page,
  browser,
}) => {
  const email = await register(page, 'Jamie');
  const openSettings = () => page.getByRole('button', { name: 'Settings', exact: true }).click();
  await openSettings();
  await page.getByRole('button', { name: 'Name, email, and password' }).click();
  const nameForm = page.getByRole('form', { name: 'Name' });
  await nameForm.getByLabel('Name').fill('Jamie Lee');
  await nameForm.getByRole('button', { name: 'Save name' }).click();
  await expect(nameForm.getByRole('status')).toContainText('Your name was saved');
  const passwordForm = page.getByRole('form', { name: 'Password' });
  await passwordForm.getByLabel('Current password').fill('a-long-test-password');
  await passwordForm.getByLabel('New password', { exact: true }).fill('another-long-password');
  await passwordForm.getByLabel('Repeat new password').fill('another-long-password');
  await passwordForm.getByRole('button', { name: 'Change password' }).click();
  await expect(passwordForm.getByRole('status')).toContainText('Your password was changed');
  await page.getByRole('button', { name: 'Close dialog' }).click();
  await openSettings();
  await expect(page.locator('.settings-account strong')).toHaveText('Jamie Lee');
  // Only administrators see the administration page.
  await expect(page.getByRole('button', { name: 'Administration' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Close dialog' }).click();

  // ADMIN_EMAILS applies at server start, so the test promotes the account directly.
  const pool = new pg.Pool({
    connectionString: process.env.DATABASE_URL ?? 'postgres://kanban:kanban@localhost:5432/kanban',
  });
  try {
    await pool.query('update users set is_admin = true where email = $1', [email]);
  } finally {
    await pool.end();
  }
  // The admin list shows every account in the test database, so the name must be unique.
  const rileyName = `Riley ${randomUUID().slice(0, 8)}`;
  const rileyContext = await browser.newContext();
  try {
    const riley = await rileyContext.newPage();
    const rileyEmail = await register(riley, rileyName);
    await page.reload();
    await openSettings();
    await page.getByRole('button', { name: 'Administration' }).click();
    await page
      .getByRole('button', { name: `Create a password reset link for ${rileyName}` })
      .click();
    const link = await page.getByLabel(`Reset link for ${rileyName}`, { exact: true }).inputValue();
    expect(link).toMatch(/\/reset\/[0-9a-f]{64}$/);

    // Riley forgot the password: the link sets a new one, signs in, and ends other sessions.
    const recovery = await (await browser.newContext()).newPage();
    await recovery.goto(link);
    await expect(recovery.getByRole('heading', { name: 'Choose a new password' })).toBeVisible();
    await recovery.getByLabel('New password', { exact: true }).fill('riley-recovered-pass');
    await recovery.getByLabel('Repeat new password').fill('riley-recovered-pass');
    await recovery.getByRole('button', { name: 'Set password and sign in' }).click();
    await expect(recovery.getByRole('button', { name: 'Create your first board' })).toBeVisible();
    expect(new URL(recovery.url()).pathname).toBe('/');
    await recovery.context().close();

    // Disabling ends Riley's remaining sessions and blocks signing in.
    await page.getByRole('button', { name: `Disable ${rileyName}` }).click();
    await expect(page.getByRole('button', { name: `Enable ${rileyName}` })).toBeVisible();
    expect((await riley.request.get('/api/auth/me')).status()).toBe(401);
    const signIn = await riley.request.post('/api/auth/login', {
      data: { email: rileyEmail, password: 'riley-recovered-pass' },
    });
    expect(signIn.status()).toBe(403);
  } finally {
    await rileyContext.close();
  }
});

test('shows progress against the done column on the board, in the sidebar, and per lane', async ({
  page,
}) => {
  await register(page, 'Kai');
  await newBoard(page);
  await newTask(page, 'Still open');
  await page.getByRole('button', { name: 'Add task to Done' }).click();
  await page.getByLabel('Title', { exact: true }).fill('Already shipped');
  await page.getByRole('button', { name: 'Create task', exact: true }).click();

  const bar = page.getByRole('progressbar', { name: 'Tasks done' });
  await expect(bar).toHaveAttribute('aria-valuetext', '1 of 2 tasks done');
  await expect(page.locator('.board-progress')).toContainText('1/2 done');
  await expect(
    page.getByRole('button', { name: 'Launch plan', exact: true }).locator('.board-count'),
  ).toHaveText('1/2');
  await page.getByRole('button', { name: 'By assignee', exact: true }).click();
  // New tasks are assigned to their creator.
  await expect(
    page.locator('.lane-label').filter({ hasText: 'Kai' }).locator('.lane-progress'),
  ).toHaveText('1 open · 1 done');

  // The done column is a setting, independent of column names.
  await page.getByRole('button', { name: 'Team · 1' }).click();
  await page.getByRole('tab', { name: 'Columns' }).click();
  const columns = page.getByRole('region', { name: 'Columns' });
  await columns.getByLabel('Review is the done column').check();
  await columns.getByRole('button', { name: 'Save columns' }).click();
  await expect(bar).toHaveAttribute('aria-valuetext', '0 of 2 tasks done');
  await columns.getByLabel('No done column (hides progress)').check();
  await columns.getByRole('button', { name: 'Save columns' }).click();
  await expect(bar).toHaveCount(0);
});

test('labels tasks, sets due dates, marks overdue tasks, and filters by both', async ({ page }) => {
  await register(page, 'Lane');
  await newBoard(page);
  await page.getByRole('button', { name: 'Team · 1' }).click();
  await page.getByRole('tab', { name: 'Labels' }).click();
  const labels = page.getByRole('region', { name: 'Labels' });
  await labels.getByRole('button', { name: 'Add label' }).click();
  await labels.getByLabel('Label 1 name').fill('Bug');
  await labels.getByLabel('Bug color').selectOption('red');
  await labels.getByRole('button', { name: 'Add label' }).click();
  await labels.getByLabel('Label 2 name').fill('Feature');
  await labels.getByRole('button', { name: 'Save labels' }).click();
  await expect(labels.getByRole('button', { name: 'Save labels' })).toBeDisabled();
  await page.getByRole('button', { name: 'Close dialog' }).click();

  const date = (days: number) => {
    const value = new Date();
    value.setDate(value.getDate() + days);
    const pad = (number: number) => String(number).padStart(2, '0');
    return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
  };
  async function task(title: string, label: string | undefined, due: string) {
    await page.getByRole('button', { name: 'Add task to Backlog' }).click();
    await page.getByLabel('Title', { exact: true }).fill(title);
    if (label) await page.getByRole('checkbox', { name: label }).check();
    await page.getByLabel('Due date').fill(due);
    await page.getByRole('button', { name: 'Create task', exact: true }).click();
  }
  await task('Crash on login', 'Bug', date(-1));
  await task('Dark mode', 'Feature', date(30));
  const crash = page.getByRole('button', { name: 'Crash on login', exact: true });
  await expect(crash.locator('.label-chip')).toHaveText('Bug');
  await expect(crash.locator('.due-chip')).toContainText('Overdue');
  await expect(
    page.getByRole('button', { name: 'Dark mode', exact: true }).locator('.due-chip'),
  ).not.toContainText('Overdue');

  const filter = page.getByLabel('Filter tasks');
  const visible = page.locator('.task-card .task-title');
  await filter.selectOption('overdue');
  await expect(visible).toHaveText(['Crash on login']);
  await filter.selectOption({ label: 'Label: Feature' });
  await expect(visible).toHaveText(['Dark mode']);
  await filter.selectOption('');
  await expect(visible).toHaveCount(2);

  // Editing keeps the labels; removing a label takes it off its tasks.
  await crash.dblclick();
  await expect(page.getByRole('checkbox', { name: 'Bug' })).toBeChecked();
  await expect(page.getByLabel('Due date')).toHaveValue(date(-1));
  await page.getByRole('button', { name: 'Cancel' }).click();
  await page.getByRole('button', { name: 'Team · 1' }).click();
  await page.getByRole('tab', { name: 'Labels' }).click();
  await labels.getByRole('button', { name: 'Remove Bug' }).click();
  await expect(labels.getByRole('status')).toContainText('removes the deleted labels from 1 task');
  await labels.getByRole('button', { name: 'Save labels' }).click();
  await page.getByRole('button', { name: 'Close dialog' }).click();
  await expect(crash.locator('.label-chip')).toHaveCount(0);
  await expect(crash.locator('.due-chip')).toContainText('Overdue');
});

test('organizes board settings in tabs and remaps keyboard shortcuts for the account', async ({
  page,
  browser,
}) => {
  const email = await register(page, 'Kai');
  await newBoard(page);
  await newTask(page, 'Remapped');
  await page.getByRole('button', { name: 'Team · 1' }).click();
  const tabs = page.getByRole('tablist', { name: 'Board settings' }).getByRole('tab');
  await expect(tabs).toHaveText(['Members', 'Columns', 'Labels', 'Shortcuts', 'General']);
  await expect(page.getByRole('tab', { name: 'Members' })).toHaveAttribute('aria-selected', 'true');
  // Arrow keys move between tabs.
  await page.getByRole('tab', { name: 'Members' }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('tab', { name: 'Columns' })).toBeFocused();
  await expect(page.getByRole('region', { name: 'Columns' })).toBeVisible();
  await page.keyboard.press('End');
  await expect(page.getByLabel('Board name')).toBeVisible();

  await page.getByRole('tab', { name: 'Shortcuts' }).click();
  const shortcuts = page.getByRole('region', { name: 'Keyboard shortcuts' });
  const advance = 'Move the focused task one column right';
  await shortcuts
    .getByRole('button', { name: `Change the key for ${advance}, currently d` })
    .click();
  await page.keyboard.press('Control+m');
  await expect(shortcuts.getByRole('status')).toContainText('single letter');
  // Choosing the key of another action swaps the two.
  await page.keyboard.press('l');
  await expect(shortcuts.getByRole('status')).toContainText('moved to d');
  await expect(
    shortcuts.getByRole('button', {
      name: 'Change the key for Focus the task to the right, currently d',
    }),
  ).toBeVisible();
  const saved = savedPreference(page, 'shortcuts');
  await shortcuts.getByRole('button', { name: 'Turn off Search tasks' }).click();
  await saved;
  await page.getByRole('button', { name: 'Close dialog' }).click();

  const card = page.getByRole('button', { name: 'Remapped', exact: true });
  await card.click();
  await page.keyboard.press('l');
  await expect(
    page.locator('.board-cell').nth(1).getByRole('button', { name: 'Remapped' }),
  ).toBeVisible();
  await expect(card).toBeFocused();
  // d now focuses to the right instead of advancing; there is nothing to the right.
  await page.keyboard.press('d');
  await expect(
    page.locator('.board-cell').nth(1).getByRole('button', { name: 'Remapped' }),
  ).toBeVisible();
  await page.keyboard.press('/');
  await expect(page.getByRole('searchbox', { name: 'Search tasks' })).not.toBeFocused();

  // The shortcuts follow the account to another browser.
  const other = await browser.newContext();
  try {
    const second = await other.newPage();
    await second.goto('/');
    await second.getByLabel('Email address').fill(email);
    await second.getByLabel('Password', { exact: true }).fill('a-long-test-password');
    await second.getByRole('button', { name: 'Sign in', exact: true }).click();
    await second.getByRole('button', { name: 'Team · 1' }).click();
    await second.getByRole('tab', { name: 'Shortcuts' }).click();
    await expect(
      second.getByRole('button', { name: `Change the key for ${advance}, currently l` }),
    ).toBeVisible();
    await expect(
      second.getByRole('button', { name: 'Change the key for Search tasks, currently off' }),
    ).toBeVisible();
    await second.getByRole('button', { name: 'Restore defaults' }).click();
    await expect(
      second.getByRole('button', { name: `Change the key for ${advance}, currently d` }),
    ).toBeVisible();
  } finally {
    await other.close();
  }
});

test('caps the done column at the height of the others and shows more on request', async ({
  page,
}) => {
  await register(page, 'Dana');
  await newBoard(page);
  await page.getByRole('button', { name: 'Dismiss tips' }).click();
  const boards = (await (await page.request.get('/api/boards')).json()) as { id: string }[];
  const boardId = boards[0]!.id;
  const board = (await (await page.request.get(`/api/boards/${boardId}`)).json()) as {
    columns: { id: string }[];
  };
  const seeded = [
    ...Array.from({ length: 3 }, (_, index) => [`Open ${index}`, 0] as const),
    ...Array.from({ length: 40 }, (_, index) => [`Shipped ${index}`, 3] as const),
  ];
  // Positions sort in seeding order; fractional-index keys must not end in 0.
  const digits = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
  const operations = seeded.map(([title, column], index) => ({
    id: randomUUID(),
    type: 'create',
    taskId: randomUUID(),
    task: {
      title,
      description: '',
      columnId: board.columns[column]!.id,
      assigneeId: null,
      position: `a1${digits[index]}`,
    },
  }));
  const batch = await page.request.post(`/api/boards/${boardId}/operations/batch`, {
    data: { operations },
  });
  expect(batch.ok()).toBe(true);
  await page.reload();
  const cells = page.locator('.board-cell');
  // A reload while a pushed change is still being fetched must not leave the board stale until
  // the next poll: the board selected during the first pass is synchronized right after it.
  await expect(cells.nth(3).getByRole('button', { name: 'Shipped 0', exact: true })).toBeVisible();
  await expect(cells.nth(0).getByRole('button', { name: 'Open 2', exact: true })).toBeVisible();
  const done = cells.nth(3);
  const backlogBox = (await cells.nth(0).boundingBox())!;
  const doneBox = (await done.boundingBox())!;
  expect(Math.abs(doneBox.height - backlogBox.height)).toBeLessThan(1);
  // No scrolling: the tasks that fit are shown, then "Show more" where the next one would be.
  expect(await done.evaluate((element) => element.scrollHeight <= element.clientHeight)).toBe(true);
  const cards = done.locator('[data-task-id]');
  const showMore = done.getByRole('button', { name: 'Show more' });
  const showAll = done.getByRole('button', { name: 'Show all tasks' });
  const showLess = done.getByRole('button', { name: 'Show less' });
  await expect(showMore).toBeVisible();
  const base = await cards.count();
  expect(base).toBeGreaterThan(0);
  expect(base).toBeLessThan(20);
  await expect(cards.last()).toHaveAccessibleName(`Shipped ${base - 1}`);
  await expect(showAll).toHaveCount(0);
  await expect(showLess).toHaveCount(0);

  await showMore.click();
  await expect(cards).toHaveCount(base + 20);
  await expect(showMore).toHaveCount(0);
  await expect(showAll).toBeVisible();
  await expect(showLess).toBeVisible();

  await showAll.click();
  await expect(cards).toHaveCount(40);
  await expect(showAll).toHaveCount(0);
  await expect(showLess).toBeVisible();

  await showLess.click();
  await expect(cards).toHaveCount(base);
  await expect(showMore).toBeVisible();
  await expect(showLess).toHaveCount(0);
  doneBox.height = (await done.boundingBox())!.height;
  expect(Math.abs(doneBox.height - backlogBox.height)).toBeLessThan(1);

  // Moving the keyboard focus past the last shown task shows it.
  await cards.last().focus();
  await page.keyboard.press('j');
  await expect(done.getByRole('button', { name: `Shipped ${base}`, exact: true })).toBeFocused();
  await expect(showLess).toBeVisible();
});

test("moves a task into the next person's lane with Shift+J and Shift+K", async ({ page }) => {
  await register(page, 'Kim');
  await newBoard(page);
  await page.getByRole('button', { name: 'Dismiss tips' }).click();
  await page.getByRole('button', { name: 'By assignee', exact: true }).click();
  // Lanes: Kim, then Unassigned. New tasks in the Unassigned lane are unassigned.
  const cells = page.locator('.board-cell');
  const lane = (index: number) => cells.nth(index * 4).locator('.task-title');
  for (const title of ['Mine', 'Loose one', 'Loose two']) {
    await cells
      .nth(title === 'Mine' ? 0 : 4)
      .getByRole('button', { name: 'Add task' })
      .click();
    await page.getByLabel('Title', { exact: true }).fill(title);
    await page.getByRole('button', { name: 'Create task', exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
  }
  await expect(lane(0)).toHaveText(['Mine']);
  await expect(lane(1)).toHaveText(['Loose one', 'Loose two']);
  const card = page.getByRole('button', { name: 'Loose one', exact: true });

  // From the top of its cell, K continues to the end of the same column in the lane above.
  await card.focus();
  await page.keyboard.press('Shift+K');
  await expect(lane(0)).toHaveText(['Mine', 'Loose one']);
  await expect(lane(1)).toHaveText(['Loose two']);
  await expect(card).toBeFocused();
  await page.keyboard.press('Shift+K');
  await expect(lane(0)).toHaveText(['Loose one', 'Mine']);
  // The first lane is the top edge.
  await page.keyboard.press('Shift+K');
  await expect(lane(0)).toHaveText(['Loose one', 'Mine']);
  await page.keyboard.press('Shift+J');
  await page.keyboard.press('Shift+J');
  // From the bottom of its cell, J continues to the start of the lane below.
  await expect(lane(1)).toHaveText(['Loose one', 'Loose two']);
  await expect(lane(0)).toHaveText(['Mine']);
  await page.keyboard.press('u');
  await expect(lane(0)).toHaveText(['Mine', 'Loose one']);

  // The move changed the assignee: the board view shows it on the card.
  await page.getByRole('button', { name: 'Board', exact: true }).click();
  await expect(card.locator('footer')).toContainText('Kim');
});

test('lets each member order the swimlanes for themselves', async ({ page, browser }) => {
  await register(page, 'Ada');
  await newBoard(page);
  const otherContext = await browser.newContext();
  try {
    const bea = await otherContext.newPage();
    const email = await register(bea, 'Bea');
    await page.getByRole('button', { name: 'Team · 1' }).click();
    await page.getByLabel('Email address').fill(email);
    await page.getByRole('button', { name: 'Add member', exact: true }).click();
    await expect(page.getByText('Member added.', { exact: false })).toBeVisible();

    // Ada moves Bea to the top; the members list and the swimlanes follow.
    const saved = savedPreference(page, 'laneOrders');
    await page.getByRole('button', { name: 'Move Bea up' }).click();
    await expect(page.locator('.member-list strong')).toHaveText(['Bea', 'Ada']);
    await saved;
    await page.getByRole('button', { name: 'Close dialog' }).click();
    await page.getByRole('button', { name: 'By assignee', exact: true }).click();
    const lanes = page.locator('.lane-label strong');
    await expect(lanes).toHaveText(['Bea', 'Ada', 'Unassigned']);
    await page.reload();
    await expect(lanes).toHaveText(['Bea', 'Ada', 'Unassigned']);

    // Bea keeps the board's own order.
    await bea.getByRole('button', { name: 'Refresh boards' }).click();
    await bea.getByRole('button', { name: 'Launch plan', exact: true }).click();
    await bea.getByRole('button', { name: 'By assignee', exact: true }).click();
    await expect(bea.locator('.lane-label strong')).toHaveText(['Ada', 'Bea', 'Unassigned']);
  } finally {
    await otherContext.close();
  }
});

test('adds a task for yourself with Enter, and opens a task ready to extend its description', async ({
  page,
}) => {
  await register(page, 'Eli');
  await newBoard(page);
  await page.getByRole('button', { name: 'Dismiss tips' }).click();

  // A new task starts at the title, assigned to you; Enter saves it.
  await page.getByRole('button', { name: 'Add task to Backlog' }).click();
  await expect(page.getByLabel('Title', { exact: true })).toBeFocused();
  await expect(
    page.getByRole('combobox', { name: 'Assignee', exact: true }).locator('option:checked'),
  ).toHaveText('Eli');
  await page.keyboard.type('Write release notes');
  await page.keyboard.press('Enter');
  const card = page.getByRole('button', { name: /^Write release notes/ });
  await expect(card.locator('footer')).toContainText('Eli');

  // Opening it puts the cursor at the end of the title; Tab leads to the description.
  // Shift+Enter adds a line there, Enter saves.
  await card.dblclick();
  const titleField = page.getByRole('textbox', { name: 'Title', exact: true });
  await expect(titleField).toBeFocused();
  await page.keyboard.type(' now');
  await page.keyboard.press('Tab');
  // By role: a label's text content also contains a textarea's initial value.
  const description = page.getByRole('textbox', { name: 'Description', exact: true });
  await expect(description).toBeFocused();
  await page.keyboard.type('First line');
  await page.keyboard.press('Shift+Enter');
  await page.keyboard.type('Second line');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(card).toHaveAccessibleName('Write release notes now');
  await card.dblclick();
  await expect(description).toHaveValue('First line\nSecond line');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Control+End');
  await page.keyboard.type('!');
  await page.keyboard.press('Enter');
  await card.dblclick();
  await expect(description).toHaveValue('First line\nSecond line!');
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();

  // In swimlanes, a lane's + keeps that lane's assignee, also Unassigned.
  await page.getByRole('button', { name: 'By assignee', exact: true }).click();
  const unassigned = page
    .locator('.lane-row')
    .filter({ has: page.locator('.lane-label').getByText('Unassigned', { exact: true }) });
  await unassigned
    .locator('.board-cell')
    .first()
    .getByRole('button', { name: /Add task/ })
    .click();
  await expect(
    page.getByRole('combobox', { name: 'Assignee', exact: true }).locator('option:checked'),
  ).toHaveText('Unassigned');
});

test('shows the keyboard shortcuts and the main tips with ?', async ({ page }) => {
  await register(page, 'Hal');
  await newBoard(page);
  await page.getByRole('button', { name: 'Dismiss tips' }).click();
  // Typing ? in a field is just text.
  const search = page.getByRole('searchbox', { name: 'Search tasks' });
  await search.fill('');
  await search.press('?');
  await expect(search).toHaveValue('?');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await search.fill('');
  await search.blur();

  await page.keyboard.press('?');
  const help = page.getByRole('dialog', { name: 'Keyboard shortcuts' });
  await expect(help).toBeVisible();
  const row = (label: string) => help.getByRole('row', { name: new RegExp(`^${label}`) });
  await expect(row('New task in the first column')).toContainText('q');
  await expect(row('Focus the task to the left')).toContainText('←');
  await expect(row('Focus the task to the left')).toContainText('h');
  await expect(help.getByRole('listitem')).toHaveCount(5);

  // The help shows the person's own keys, and links to where they are changed.
  await help.getByRole('button', { name: 'Change your shortcuts' }).click();
  await expect(page.getByRole('tab', { name: 'Shortcuts' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await page
    .getByRole('button', { name: 'Change the key for New task in the first column, currently q' })
    .click();
  await page.keyboard.press('n');
  await page.getByRole('button', { name: 'Close dialog' }).click();
  await page.keyboard.press('?');
  await expect(row('New task in the first column')).toContainText('n');
  await page.keyboard.press('Escape');
  await expect(help).toHaveCount(0);

  // j and k scroll the help when it does not fit.
  await page.setViewportSize({ width: 1280, height: 500 });
  await page.keyboard.press('?');
  await expect(help).toBeVisible();
  const scrolled = () => help.evaluate((dialog) => dialog.scrollTop);
  expect(await scrolled()).toBe(0);
  await page.keyboard.press('j');
  await page.keyboard.press('j');
  await expect.poll(scrolled).toBeGreaterThan(0);
  const down = await scrolled();
  await page.keyboard.press('k');
  await expect.poll(scrolled).toBeLessThan(down);
});

test('switches boards with Ctrl+J and Ctrl+K in the sidebar order, wrapping around', async ({
  page,
}) => {
  await register(page, 'Mo');
  await newBoard(page);
  await page.getByRole('button', { name: 'Dismiss tips' }).click();
  for (const name of ['Second project', 'Third project']) {
    await page.getByRole('button', { name: 'New board', exact: true }).click();
    await page.getByLabel('Board name').fill(name);
    await page.getByRole('button', { name: 'Create board', exact: true }).click();
    await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
  }
  const order = await page
    .getByRole('navigation', { name: 'Workspaces' })
    .getByRole('button')
    .evaluateAll((buttons) =>
      buttons.map((button) => button.querySelector('.sidebar-label')?.textContent ?? ''),
    );
  expect(order).toHaveLength(3);
  const heading = page.getByRole('heading', { level: 1 });
  const start = order.indexOf((await heading.textContent())!);
  for (const step of [1, 1, 1, -1]) {
    const current = order.indexOf((await heading.textContent())!);
    await page.keyboard.press(step === 1 ? 'Control+j' : 'Control+k');
    await expect(heading).toHaveText(order[(current + step + 3) % 3]!);
  }
  await expect(heading).toHaveText(order[(start + 2) % 3]!);
  await page.keyboard.press('Control+j');
  await expect(heading).toHaveText(order[start]!);
  await page.keyboard.press('Control+k');
  await expect(heading).toHaveText(order[(start + 2) % 3]!);
  // In a text field, J is just a letter.
  const search = page.getByRole('searchbox', { name: 'Search tasks' });
  await search.press('Shift+J');
  await expect(search).toHaveValue('J');
  await expect(heading).toHaveText(order[(start + 2) % 3]!);
});

test('deletes the focused task with Shift+D after a confirmation that Enter accepts', async ({
  page,
}) => {
  await register(page, 'Dee');
  await newBoard(page);
  await page.getByRole('button', { name: 'Dismiss tips' }).click();
  await newTask(page, 'Keep me');
  await newTask(page, 'Remove me');
  const keep = page.getByRole('button', { name: 'Keep me', exact: true });
  const remove = page.getByRole('button', { name: 'Remove me', exact: true });
  const confirm = page.getByRole('dialog', { name: 'Delete task?' });

  // Escape keeps the task and its focus.
  await remove.focus();
  await page.keyboard.press('Shift+D');
  await expect(confirm).toContainText('Delete “Remove me”');
  await expect(confirm.getByRole('button', { name: 'Delete task' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(confirm).toHaveCount(0);
  await expect(remove).toBeFocused();

  // Enter deletes it right away, and the focus moves to a neighbouring task.
  await page.keyboard.press('Shift+D');
  await page.keyboard.press('Enter');
  await expect(remove).toHaveCount(0);
  await expect(keep).toBeFocused();
  await expect(page.getByText('All changes synced', { exact: true })).toBeVisible();
  await page.reload();
  await expect(keep).toBeVisible();
  await expect(remove).toHaveCount(0);
  // Lower-case d still advances instead.
  await keep.focus();
  await page.keyboard.press('d');
  await expect(
    page.locator('.board-cell').nth(1).getByRole('button', { name: 'Keep me' }),
  ).toBeVisible();
});

test('moves the focused task with Shift+H/J/K/L, and undoes those moves with u', async ({
  page,
}) => {
  await register(page, 'Hal');
  await newBoard(page);
  await page.getByRole('button', { name: 'Dismiss tips' }).click();
  for (const title of ['First', 'Second', 'Third']) await newTask(page, title);
  const backlog = page.locator('.board-cell').nth(0);
  const doing = page.locator('.board-cell').nth(1);
  const titles = (cell: typeof backlog) => cell.locator('.task-title');
  await expect(titles(backlog)).toHaveText(['First', 'Second', 'Third']);
  const first = page.getByRole('button', { name: 'First', exact: true });

  await first.focus();
  await page.keyboard.press('Shift+J');
  await expect(titles(backlog)).toHaveText(['Second', 'First', 'Third']);
  await expect(first).toBeFocused();
  await page.keyboard.press('Shift+J');
  await expect(titles(backlog)).toHaveText(['Second', 'Third', 'First']);
  await page.keyboard.press('Shift+K');
  await expect(titles(backlog)).toHaveText(['Second', 'First', 'Third']);
  // L works like d: to the end of the next column.
  await page.keyboard.press('Shift+L');
  await expect(titles(doing)).toHaveText(['First']);
  await expect(first).toBeFocused();
  await page.keyboard.press('Shift+H');
  await expect(titles(backlog)).toHaveText(['Second', 'Third', 'First']);
  // At the left edge, H does nothing.
  await page.keyboard.press('Shift+H');
  await expect(titles(backlog)).toHaveText(['Second', 'Third', 'First']);

  await page.keyboard.press('u');
  await expect(titles(doing)).toHaveText(['First']);
  await page.keyboard.press('u');
  await expect(titles(backlog)).toHaveText(['Second', 'First', 'Third']);
});

test('assigns a task to the member named with +name in its title', async ({ page }) => {
  await register(page, 'Kim Berg');
  await newBoard(page);
  await page.getByRole('button', { name: 'Dismiss tips' }).click();
  await page.getByRole('button', { name: 'Add task to Backlog' }).click();
  await page.getByRole('combobox', { name: 'Assignee', exact: true }).selectOption('');
  const title = page.getByRole('textbox', { name: 'Title', exact: true });
  await title.fill('Call the bank +zoe');
  await expect(page.getByRole('status').filter({ hasText: 'No member is called' })).toBeVisible();
  await title.fill('Call the bank +ki');
  await expect(page.getByText('Assigned to Kim Berg when saved.')).toBeVisible();
  await title.press('Enter');
  const card = page.getByRole('button', { name: 'Call the bank', exact: true });
  await expect(card).toBeVisible();
  await expect(card.locator('footer')).toContainText('Kim Berg');

  // An unknown name stays in the title, and the assignee field decides.
  await page.getByRole('button', { name: 'Add task to Backlog' }).click();
  await page.getByRole('combobox', { name: 'Assignee', exact: true }).selectOption('');
  await page.getByRole('textbox', { name: 'Title', exact: true }).fill('Water +plants');
  await page.getByRole('button', { name: 'Create task', exact: true }).click();
  const other = page.getByRole('button', { name: 'Water +plants', exact: true });
  await expect(other).toBeVisible();
  await expect(other.locator('footer')).toContainText('Unassigned');
});

test('undoes task moves with u and redoes them with Ctrl+R', async ({ page }) => {
  await register(page, 'Uma');
  await newBoard(page);
  await page.getByRole('button', { name: 'Dismiss tips' }).click();
  await newTask(page, 'Ship it');
  const cells = page.locator('.board-cell');
  const card = page.getByRole('button', { name: 'Ship it', exact: true });
  const inColumn = (index: number) =>
    expect(cells.nth(index).getByRole('button', { name: 'Ship it' })).toBeVisible();

  await card.focus();
  await page.keyboard.press('d');
  await inColumn(1);
  await page.keyboard.press('d');
  await inColumn(2);
  await page.keyboard.press('u');
  await inColumn(1);
  await expect(card).toBeFocused();
  await page.keyboard.press('u');
  await inColumn(0);
  // Nothing left to undo.
  await page.keyboard.press('u');
  await inColumn(0);
  await page.keyboard.press('Control+r');
  await inColumn(1);
  await page.keyboard.press('Control+r');
  await inColumn(2);

  // A new move clears what could be redone.
  await page.keyboard.press('u');
  await inColumn(1);
  await page.keyboard.press('Shift+H');
  await inColumn(0);
  await page.keyboard.press('u');
  await inColumn(1);
  await expect(page.getByText('All changes synced', { exact: true })).toBeVisible();
  await page.reload();
  await inColumn(1);
});

test('edits task titles and descriptions in Vim mode with a configuration file', async ({
  page,
}) => {
  await register(page, 'Vic');
  await newBoard(page);
  await page.getByRole('button', { name: 'Dismiss tips' }).click();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page
    .getByRole('checkbox', { name: 'Edit task titles and descriptions with Vim keys' })
    .check();
  const config = page.getByLabel('Configuration file');
  await config.fill('let mapleader = " "\nimap jk <Esc>\nsyntax on');
  await expect(page.getByRole('list', { name: 'Configuration problems' })).toContainText(
    'Line 3: “syntax” is not supported here.',
  );
  await config.fill('let mapleader = " "\nimap jk <Esc>\nnnoremap <Leader>w :w<CR>');
  const saved = savedPreference(page, 'vimConfig');
  await page.getByRole('button', { name: 'Save configuration' }).click();
  await saved;
  await page.getByRole('button', { name: 'Close dialog' }).click();

  // A new task starts in insert mode in the title; Enter saves.
  await page.getByRole('button', { name: 'Add task to Backlog' }).click();
  const title = page.getByRole('textbox', { name: 'Title' });
  await expect(title).toBeFocused();
  // The cursor is drawn by the editor and does not blink.
  const cursorLayers = page.locator('.vim-field .cm-cursorLayer');
  await expect(cursorLayers.first()).toBeAttached();
  expect(
    await cursorLayers.evaluateAll((layers) =>
      layers.map((layer) => getComputedStyle(layer).animationName),
    ),
  ).toEqual(expect.arrayContaining(['none']));
  expect(
    await cursorLayers.evaluateAll((layers) =>
      layers.every((layer) => getComputedStyle(layer).animationName === 'none'),
    ),
  ).toBe(true);
  await page.keyboard.type('Vim task');
  await page.keyboard.press('Enter');
  const card = page.getByRole('button', { name: 'Vim task', exact: true });
  await expect(card).toBeVisible();

  // An existing task opens in normal mode in the title; Tab leads to the description. There A
  // appends, the configured jk leaves insert mode, and Enter in normal mode saves.
  await card.dblclick();
  const description = page.getByRole('textbox', { name: 'Description' });
  await expect(title).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(description).toBeFocused();
  await page.keyboard.type('Aline one');
  await page.keyboard.press('Enter');
  await page.keyboard.type('line two');
  await page.keyboard.type('jk');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(card).toContainText('line one');

  // Normal mode keys edit; :q closes without saving, Escape in normal mode closes too.
  await card.dblclick();
  await expect(title).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(description).toBeFocused();
  await page.keyboard.type('dd');
  await page.keyboard.type(':q');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await card.dblclick();
  await expect(description).toContainText('line two');
  await expect(title).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(description).toBeFocused();
  // The Space leader mapping saves, although Space alone also moves right in Vim.
  await page.keyboard.type('ddk');
  await page.keyboard.press(' ');
  await page.keyboard.type('w');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await card.dblclick();
  await expect(description).not.toContainText('line two');
  await expect(description).toContainText('line one');
  await expect(title).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(description).toBeFocused();
  // One Escape in normal mode does nothing; leaving insert mode does not count either.
  await page.keyboard.press('Escape');
  await page.waitForTimeout(600);
  await page.keyboard.press('i');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(1);
  await page.waitForTimeout(600);
  // Two in quick succession close it.
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('hides task form fields chosen in the settings, keeping their values', async ({ page }) => {
  await register(page, 'Fay');
  await newBoard(page);
  await page.getByRole('button', { name: 'Dismiss tips' }).click();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const saved = savedPreference(page, 'formFields');
  for (const field of ['Status', 'Assignee', 'Due date'])
    await page.getByRole('checkbox', { name: field, exact: true }).uncheck();
  await saved;
  await page.getByRole('button', { name: 'Close dialog' }).click();

  // A new task in Doing still goes to Doing and is still assigned to its creator.
  await page.getByRole('button', { name: 'Add task to Doing' }).click();
  const form = page.getByRole('dialog', { name: 'New task' });
  await expect(form.getByRole('combobox')).toHaveCount(0);
  await expect(form.getByLabel('Due date')).toHaveCount(0);
  await page.keyboard.type('Quiet task');
  await page.keyboard.press('Enter');
  const card = page
    .locator('.board-cell')
    .nth(1)
    .getByRole('button', { name: 'Quiet task', exact: true });
  await expect(card.locator('footer')).toContainText('Fay');

  // Editing with the fields hidden keeps them; showing Status again brings it back.
  await card.dblclick();
  await page.getByRole('textbox', { name: 'Description' }).fill('Details');
  await page.keyboard.press('Enter');
  await expect(card.locator('footer')).toContainText('Fay');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('checkbox', { name: 'Status', exact: true }).check();
  await page.getByRole('button', { name: 'Close dialog' }).click();
  await card.press('Enter');
  await expect(
    page.getByRole('combobox', { name: 'Status', exact: true }).locator('option:checked'),
  ).toHaveText('Doing');
  await expect(page.getByRole('combobox', { name: 'Assignee', exact: true })).toHaveCount(0);
});
