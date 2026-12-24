import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { tipsFor } from '../src/client/OnboardingTips';
import { TIP_COUNT } from '../src/client/preferences';
import { resolveShortcuts } from '../src/client/task-shortcuts';

const text = (shortcuts: Parameters<typeof resolveShortcuts>[0]) =>
  tipsFor(resolveShortcuts(shortcuts)).map((tip) =>
    typeof tip.text === 'string' ? tip.text : renderToStaticMarkup(tip.text),
  );

describe('board tips', () => {
  it('has as many tips as the recorded progress counts', () => {
    expect(tipsFor(resolveShortcuts({}))).toHaveLength(TIP_COUNT);
  });

  it('starts with the help key and shows each person’s own keys', () => {
    const [help, add, move] = text({});
    expect(help).toContain('<kbd>?</kbd>');
    expect(add).toContain('<kbd>q</kbd>');
    expect(move).toContain('<kbd>h</kbd>');
    const custom = text({ help: null, add: 'n', left: null });
    expect(custom[0]).toContain('Team → Shortcuts');
    expect(custom[1]).toContain('<kbd>n</kbd>');
    expect(custom[2]).toContain('the arrow keys');
    expect(custom[2]).not.toContain('<kbd>j</kbd>');
  });
});
