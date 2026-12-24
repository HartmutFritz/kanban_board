/**
 * The Vim mode configuration file: a small vimrc dialect for task titles and descriptions.
 *
 *   " comments                      let mapleader = " "
 *   imap jk <Esc>                   nnoremap <Leader>w :w<CR>
 *   map / noremap, with n, i, v, x  unmap, nunmap, …   mapclear, nmapclear, …
 *   set option, set nooption, set option=value
 *
 * Parsing is separate from applying, so the settings can point out errors without loading
 * the editor.
 */
import { VIM_CONFIG_LIMIT } from '../shared/domain';

type VimContext = 'normal' | 'insert' | 'visual';

export type VimCommand =
  | {
      kind: 'map';
      line: number;
      recursive: boolean;
      lhs: string;
      rhs: string;
      context?: VimContext;
    }
  | { kind: 'unmap'; line: number; lhs: string; context?: VimContext }
  | { kind: 'mapclear'; line: number; context?: VimContext }
  | { kind: 'set'; line: number; name: string; value: boolean | number | string };

/**
 * Mappings use this key in place of <Leader>. It has no meaning of its own, so Vim waits for the
 * keys after it; a Space or comma leader would otherwise run its own command at once. The field
 * turns a press of the leader key into it.
 */
export const LEADER_PLACEHOLDER = '<F20>';

export interface VimConfigError {
  line: number;
  message: string;
}

const CONTEXTS: Record<string, VimContext | undefined> = {
  '': undefined,
  n: 'normal',
  i: 'insert',
  v: 'visual',
  x: 'visual',
};
const MAP = /^([a-z]?)(nore)?map(!?)(?:\s+(.*))?$/;
const UNMAP = /^([a-z]?)unmap(!?)\s+(\S+)$/;
const MAPCLEAR = /^([a-z]?)mapclear(!?)$/;
const SET = /^set(?:local|global)?\s+(.+)$/;
const LEADER = /^let\s+(?:g:)?mapleader\s*=\s*(["'])(.*)\1$/;
const MAP_ARGUMENTS = new Set(['<silent>', '<buffer>', '<nowait>', '<unique>']);

function context(prefix: string, line: number, errors: VimConfigError[]) {
  if (Object.hasOwn(CONTEXTS, prefix)) return { ok: true as const, value: CONTEXTS[prefix] };
  errors.push({
    line,
    message: `Only normal (n), insert (i), and visual (v, x) mappings are supported.`,
  });
  return { ok: false as const };
}

/** The leader as the key it is typed with: `" "`, `"\<Space>"`, or one character. */
function leaderKey(value: string) {
  if (/^\\<space>$/i.test(value)) return ' ';
  return value.replace(/^\\(.)$/, '$1');
}

export function parseVimConfig(text: string): {
  commands: VimCommand[];
  errors: VimConfigError[];
  /** The key that starts leader mappings. */
  leader: string;
} {
  const commands: VimCommand[] = [];
  const errors: VimConfigError[] = [];
  if (text.length > VIM_CONFIG_LIMIT)
    return {
      commands,
      errors: [{ line: 0, message: `The file is longer than ${VIM_CONFIG_LIMIT} characters.` }],
      leader: '\\',
    };
  // Vim's default leader is a backslash.
  let leader = '\\';
  const withLeader = (keys: string) => keys.replace(/<leader>/gi, LEADER_PLACEHOLDER);
  text.split(/\r?\n/).forEach((raw, index) => {
    const line = index + 1;
    const source = raw.trim().replace(/^:+\s*/, '');
    if (!source || source.startsWith('"')) return;
    const fail = (message: string) => errors.push({ line, message });

    const leaderMatch = LEADER.exec(source);
    if (leaderMatch) {
      const value = leaderKey(leaderMatch[2]!);
      if ([...value].length !== 1) return fail('The leader is a single key, like " " or ",".');
      leader = value;
      return;
    }
    const mapclear = MAPCLEAR.exec(source);
    if (mapclear) {
      const scope = context(mapclear[1]!, line, errors);
      if (scope.ok) commands.push({ kind: 'mapclear', line, context: scope.value });
      return;
    }
    const unmap = UNMAP.exec(source);
    if (unmap) {
      const scope = context(unmap[1]!, line, errors);
      if (scope.ok)
        commands.push({ kind: 'unmap', line, lhs: withLeader(unmap[3]!), context: scope.value });
      return;
    }
    const map = MAP.exec(source);
    if (map) {
      const scope = context(map[1]!, line, errors);
      if (!scope.ok) return;
      const words = (map[4] ?? '').trim().split(/\s+/);
      while (words.length && MAP_ARGUMENTS.has(words[0]!.toLowerCase())) words.shift();
      if (words[0]?.toLowerCase() === '<expr>')
        return fail('Expression mappings (<expr>) are not supported.');
      const [lhs, ...rest] = words;
      const rhs = rest.join(' ');
      if (!lhs || !rhs) return fail('A mapping needs keys and what they do, like: imap jk <Esc>');
      commands.push({
        kind: 'map',
        line,
        recursive: !map[2],
        lhs: withLeader(lhs),
        rhs: withLeader(rhs),
        context: scope.value,
      });
      return;
    }
    const set = SET.exec(source);
    if (set) {
      for (const option of set[1]!.split(/\s+/)) {
        const assignment = /^([a-z]+)[=:](.*)$/i.exec(option);
        if (assignment) {
          const [, name, value] = assignment;
          commands.push({
            kind: 'set',
            line,
            name: name!,
            value: /^\d+$/.test(value!) ? Number(value) : value!,
          });
        } else if (/^no[a-z]+$/i.test(option) && option.length > 2)
          commands.push({ kind: 'set', line, name: option.slice(2), value: false });
        else if (/^[a-z]+$/i.test(option))
          commands.push({ kind: 'set', line, name: option, value: true });
        else fail(`“${option}” is not an option setting.`);
      }
      return;
    }
    fail(`“${source.split(/\s+/)[0]}” is not supported here.`);
  });
  return { commands, errors, leader };
}
