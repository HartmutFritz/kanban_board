/**
 * "+name" in a task title assigns the task: `Fix the login +kim` is saved as `Fix the login`,
 * assigned to Kim. A name matches a board member's first name or full name (spaces left out),
 * ignoring case and accents, or the start of one when that is unique.
 */

interface Person {
  id: string;
  name: string;
}

export type TitleAssignee<P extends Person> =
  /** The title names no one. */
  | { kind: 'none' }
  /** One member: the task goes to them, with `title` (the mention left out). */
  | { kind: 'match'; token: string; member: P; title: string }
  /** Several members fit; the title is kept as typed. */
  | { kind: 'ambiguous'; token: string; members: P[] }
  /** No member fits; the title is kept as typed. */
  | { kind: 'unknown'; token: string };

// A plus at the start or after a space, then letters, digits, ".", "_", or "-", up to a space or
// the end. "C++" or "1 + 2" mention no one.
const MENTION = /(^|\s)\+([\p{L}\p{N}._-]+)(?=\s|$)/gu;

const normalize = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

export function titleAssignee<P extends Person>(title: string, members: P[]): TitleAssignee<P> {
  const mentions = [...title.matchAll(MENTION)];
  // With several mentions, the last one counts.
  const mention = mentions.at(-1);
  if (!mention) return { kind: 'none' };
  const token = mention[2]!;
  const wanted = normalize(token);
  const keys = (member: P) => {
    const words = normalize(member.name).split(/\s+/).filter(Boolean);
    return { full: words.join(''), words };
  };
  const exact = members.filter((member) => {
    const { full, words } = keys(member);
    return full === wanted || words[0] === wanted;
  });
  const fitting = exact.length
    ? exact
    : members.filter((member) => {
        const { full, words } = keys(member);
        return full.startsWith(wanted) || words.some((word) => word.startsWith(wanted));
      });
  if (fitting.length > 1) return { kind: 'ambiguous', token, members: fitting };
  const member = fitting[0];
  if (!member) return { kind: 'unknown', token };
  const start = mention.index + mention[1]!.length;
  const rest = title.slice(0, start) + title.slice(start + 1 + token.length);
  return { kind: 'match', token, member, title: rest.replace(/\s+/g, ' ').trim() };
}
