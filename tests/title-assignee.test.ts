import { describe, expect, it } from 'vitest';
import { titleAssignee } from '../src/client/title-assignee';

const members = [
  { id: 'kim', name: 'Kim Berg' },
  { id: 'anna', name: 'Anna Müller' },
  { id: 'andreas', name: 'Andreas Öz' },
  { id: 'lea', name: 'Léa' },
];

describe('+name in a task title', () => {
  it('assigns by first name, full name, or a unique start, ignoring case and accents', () => {
    expect(titleAssignee('Fix the login +kim', members)).toMatchObject({
      kind: 'match',
      member: { id: 'kim' },
      title: 'Fix the login',
    });
    expect(titleAssignee('+KimBerg call the bank', members)).toMatchObject({
      member: { id: 'kim' },
      title: 'call the bank',
    });
    expect(titleAssignee('Plan +lea the trip', members)).toMatchObject({
      member: { id: 'lea' },
      title: 'Plan the trip',
    });
    expect(titleAssignee('Taxes +andr', members)).toMatchObject({ member: { id: 'andreas' } });
    // A later word of the name works too.
    expect(titleAssignee('Taxes +muller', members)).toMatchObject({ member: { id: 'anna' } });
  });

  it('keeps the title as typed when the name fits several members or none', () => {
    expect(titleAssignee('Taxes +an', members)).toMatchObject({
      kind: 'ambiguous',
      members: [{ id: 'anna' }, { id: 'andreas' }],
    });
    expect(titleAssignee('Taxes +zoe', members)).toEqual({ kind: 'unknown', token: 'zoe' });
  });

  it('prefers an exact name over a longer one that starts the same way', () => {
    const team = [...members, { id: 'ann', name: 'Ann' }];
    expect(titleAssignee('Taxes +ann', team)).toMatchObject({ member: { id: 'ann' } });
  });

  it('ignores plus signs that are not mentions, and uses the last mention', () => {
    expect(titleAssignee('Port to C++', members)).toEqual({ kind: 'none' });
    expect(titleAssignee('Check 1 + 2', members)).toEqual({ kind: 'none' });
    expect(titleAssignee('a+kim', members)).toEqual({ kind: 'none' });
    expect(titleAssignee('+anna then +kim', members)).toMatchObject({
      member: { id: 'kim' },
      title: '+anna then',
    });
  });
});
