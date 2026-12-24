import { describe, expect, it } from 'vitest';
import { orderMembers } from '../src/shared/domain';

const members = ['ana', 'ben', 'cleo', 'dev'].map((id) => ({ id }));
const ids = (list: { id: string }[]) => list.map((member) => member.id);

describe('personal swimlane order', () => {
  it('keeps the board order without a personal order', () => {
    expect(ids(orderMembers(members))).toEqual(['ana', 'ben', 'cleo', 'dev']);
  });

  it('puts ordered members first and new ones after, ignoring members who left', () => {
    expect(ids(orderMembers(members, ['cleo', 'gone', 'ana']))).toEqual([
      'cleo',
      'ana',
      'ben',
      'dev',
    ]);
  });
});
