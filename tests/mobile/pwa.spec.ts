import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';

async function createBoard(page: Page) {
  await page.goto('/');
  await page.getByRole('button', { name: 'Create an account' }).tap();
  await page.getByLabel('Your name').fill('Mobile user');
  await page.getByLabel('Email address').fill(`${randomUUID()}@example.com`);
  await page.getByLabel('Password', { exact: true }).fill('a-long-test-password');
  await page.getByLabel('Repeat password').fill('a-long-test-password');
  await page.getByRole('button', { name: 'Create account', exact: true }).tap();
  await page.getByRole('button', { name: 'Create your first board' }).tap();
  await page.getByLabel('Board name').fill('Mobile board');
  await page.getByRole('button', { name: 'Create board', exact: true }).tap();
  await expect(page.getByRole('heading', { name: 'Mobile board' })).toBeVisible();
  await page.getByRole('button', { name: 'Dismiss tips' }).tap();
}
async function offlineShell(page: Page) {
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller)
      await new Promise<void>((resolve) =>
        navigator.serviceWorker.addEventListener('controllerchange', () => resolve(), {
          once: true,
        }),
      );
  });
}
function applied(page: Page) {
  return page.waitForResponse(
    (response) =>
      response.url().endsWith('/operations/batch') &&
      response.request().method() === 'POST' &&
      response.ok(),
  );
}
async function addTask(page: Page, title: string) {
  await page.getByRole('button', { name: 'Add task to Backlog' }).tap();
  await page.getByLabel('Title', { exact: true }).fill(title);
  await page.getByRole('button', { name: 'Create task', exact: true }).tap();
  await expect(page.getByRole('button', { name: title, exact: true })).toBeVisible();
}

test('provides installable icons, safe mobile layout, and offline storage controls', async ({
  page,
}) => {
  await createBoard(page);
  await offlineShell(page);
  const manifest = (await (await page.request.get('/manifest.webmanifest')).json()) as {
    start_url: string;
    scope: string;
    display: string;
    icons: { src: string; sizes: string; purpose: string }[];
  };
  expect(manifest).toMatchObject({ start_url: '/', scope: '/', display: 'standalone' });
  expect(manifest.icons).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ sizes: '192x192' }),
      expect.objectContaining({ sizes: '512x512', purpose: 'maskable' }),
    ]),
  );
  for (const icon of manifest.icons) {
    const response = await page.request.get(icon.src);
    expect(response.ok()).toBe(true);
    expect(response.headers()['content-type']).toContain('image/png');
  }
  const dimensions = await page.evaluate(
    async (icons) =>
      Promise.all(
        icons.map(async (icon) => {
          const image = new Image();
          image.src = icon.src;
          await image.decode();
          return `${image.naturalWidth}x${image.naturalHeight}`;
        }),
      ),
    manifest.icons,
  );
  expect(dimensions).toEqual(manifest.icons.map((icon) => icon.sizes));
  expect((await page.request.get('/apple-touch-icon.png')).ok()).toBe(true);
  await expect(page.locator('meta[name="viewport"]')).toHaveAttribute(
    'content',
    /viewport-fit=cover/,
  );
  await page.getByRole('button', { name: 'Settings', exact: true }).tap();
  await expect(page.getByRole('group', { name: 'Offline access' })).toContainText('Ready');
  await expect(page.getByRole('group', { name: 'Offline access' })).toContainText(
    'Downloaded boards',
  );
  await page.getByRole('button', { name: 'Close dialog' }).tap();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('edits, creates, and reloads tasks offline, then syncs when the phone resumes', async ({
  page,
  context,
}) => {
  await createBoard(page);
  const saved = applied(page);
  await addTask(page, 'Phone task');
  await saved;
  await offlineShell(page);
  await context.setOffline(true);
  await page.getByRole('button', { name: 'Phone task', exact: true }).tap();
  await expect(page.getByRole('dialog', { name: 'Task details' })).toBeVisible();
  await page.getByLabel('Title', { exact: true }).fill('Edited on the phone');
  await page
    .getByRole('combobox', { name: 'Status', exact: true })
    .selectOption({ label: 'Doing' });
  await page.getByRole('button', { name: 'Save changes', exact: true }).tap();
  await addTask(page, 'Created offline on the phone');
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Mobile board' })).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Edited on the phone', exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Created offline on the phone', exact: true }),
  ).toBeVisible();
  await expect(page.getByText('Working offline', { exact: true })).toBeVisible();
  // Closing the app window must not lose saved work or require a network load.
  await page.close();
  const reopened = await context.newPage();
  await reopened.goto('/');
  await expect(
    reopened.getByRole('button', { name: 'Edited on the phone', exact: true }),
  ).toBeVisible();
  await expect(
    reopened.getByRole('button', { name: 'Created offline on the phone', exact: true }),
  ).toBeVisible();
  await expect(reopened.getByText('Working offline', { exact: true })).toBeVisible();
  await context.setOffline(false);
  await reopened.evaluate(() =>
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })),
  );
  await expect(reopened.getByText('All changes synced', { exact: true })).toBeVisible({
    timeout: 20_000,
  });
  const boards = (await (await reopened.request.get('/api/boards')).json()) as { id: string }[];
  const snapshot = (await (await reopened.request.get(`/api/boards/${boards[0]!.id}`)).json()) as {
    tasks: { title: string; columnId: string }[];
    columns: { id: string; name: string }[];
  };
  expect(snapshot.tasks.map((task) => task.title).sort()).toEqual([
    'Created offline on the phone',
    'Edited on the phone',
  ]);
  expect(snapshot.tasks.find((task) => task.title === 'Edited on the phone')?.columnId).toBe(
    snapshot.columns.find((column) => column.name === 'Doing')?.id,
  );
});

test('lets touch swipes scroll cards and uses a long press for dragging', async ({
  page,
  context,
  browserName,
}) => {
  test.skip(
    browserName !== 'chromium',
    'Native touch gesture injection uses Chromium CDP. Tap editing and offline reload are covered in both engines.',
  );
  await createBoard(page);
  const saved = applied(page);
  await addTask(page, 'Touch drag task');
  await saved;
  const card = page.getByRole('button', { name: 'Touch drag task', exact: true });
  await card.scrollIntoViewIfNeeded();
  const source = await card.boundingBox();
  if (!source) throw new Error('Task is not visible');
  const client = await context.newCDPSession(page);
  const start = { x: source.x + source.width / 2, y: source.y + source.height / 2 };
  await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [start] });
  await client.send('Input.dispatchTouchEvent', {
    type: 'touchMove',
    touchPoints: [{ x: start.x - 80, y: start.y }],
  });
  await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect
    .poll(() => page.locator('.board-scroll').evaluate((element) => element.scrollLeft))
    .toBeGreaterThan(0);
  await expect(page.locator('.drag-preview')).toHaveCount(0);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.locator('.board-scroll').evaluate((element) => {
    element.scrollLeft = 0;
  });
  await card.scrollIntoViewIfNeeded();
  const nextSource = await card.boundingBox();
  const doing = await page.locator('.board-cell').nth(1).boundingBox();
  if (!nextSource || !doing) throw new Error('Drag targets are missing');
  await client.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [
      { x: nextSource.x + nextSource.width / 2, y: nextSource.y + nextSource.height / 2 },
    ],
  });
  await expect(page.locator('.drag-preview')).toBeVisible();
  await client.send('Input.dispatchTouchEvent', {
    type: 'touchMove',
    touchPoints: [
      { x: Math.min(doing.x + doing.width / 2, page.viewportSize()!.width - 12), y: doing.y + 70 },
    ],
  });
  await expect(page.locator('.board-cell').nth(1)).toHaveClass(/drop-active/);
  const moved = applied(page);
  await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await moved;
  await expect(
    page
      .locator('.board-cell')
      .nth(1)
      .getByRole('button', { name: 'Touch drag task', exact: true }),
  ).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
});
