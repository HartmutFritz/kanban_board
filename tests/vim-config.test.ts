import { describe, expect, it } from 'vitest';
import { parseVimConfig } from '../src/client/vim-config';

describe('Vim configuration file', () => {
  it('reads mappings, options, and the leader, skipping comments', () => {
    const { commands, errors } = parseVimConfig(
      [
        '" my setup',
        '',
        'let mapleader = " "',
        'imap jk <Esc>',
        ':nnoremap <silent> <Leader>w :w<CR>',
        'vmap < <gv',
        'nunmap Q',
        'set textwidth=72 nopcre',
      ].join('\n'),
    );
    expect(errors).toEqual([]);
    expect(commands).toEqual([
      { kind: 'map', line: 4, recursive: true, lhs: 'jk', rhs: '<Esc>', context: 'insert' },
      {
        kind: 'map',
        line: 5,
        recursive: false,
        lhs: '<F20>w',
        rhs: ':w<CR>',
        context: 'normal',
      },
      { kind: 'map', line: 6, recursive: true, lhs: '<', rhs: '<gv', context: 'visual' },
      { kind: 'unmap', line: 7, lhs: 'Q', context: 'normal' },
      { kind: 'set', line: 8, name: 'textwidth', value: 72 },
      { kind: 'set', line: 8, name: 'pcre', value: false },
    ]);
  });

  it('marks leader mappings and reports the leader key, a backslash unless one is set', () => {
    const backslash = parseVimConfig('nmap <leader>x dd');
    expect(backslash.commands[0]).toMatchObject({ lhs: '<F20>x' });
    expect(backslash.leader).toBe('\\');
    expect(parseVimConfig('let mapleader = " "').leader).toBe(' ');
    expect(parseVimConfig('let mapleader = "\\<Space>"').leader).toBe(' ');
    expect(parseVimConfig("let mapleader = ','").leader).toBe(',');
    expect(parseVimConfig('let mapleader = ""').errors).toHaveLength(1);
  });

  it('reports lines it cannot use, with their line numbers', () => {
    const { commands, errors } = parseVimConfig(
      ['syntax on', 'omap a b', 'nmap x', 'nnoremap <expr> j v:count', 'imap jj <Esc>'].join('\n'),
    );
    expect(commands).toHaveLength(1);
    expect(errors.map((error) => error.line)).toEqual([1, 2, 3, 4]);
    expect(errors[0]!.message).toContain('“syntax” is not supported');
  });
});
