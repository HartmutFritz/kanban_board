import {
  boolean,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import type {
  FieldVersions,
  FormFields,
  LabelColor,
  Receipt,
  Shortcuts,
} from '../shared/domain.js';

export const users = pgTable('users', {
  id: uuid().primaryKey(),
  email: text().notNull().unique(),
  name: text().notNull(),
  passwordHash: text('password_hash').notNull(),
  tipsDismissed: boolean('tips_dismissed').notNull().default(false),
  sidebarCollapsed: boolean('sidebar_collapsed'),
  /** Keyboard shortcuts that differ from the defaults; see `shortcutsSchema`. */
  shortcuts: jsonb().$type<Shortcuts>().notNull().default({}),
  /** Vim keys in task fields, and the account's Vim configuration file. */
  vimMode: boolean('vim_mode').notNull().default(false),
  vimConfig: text('vim_config').notNull().default(''),
  /** Task form fields this account hides; see `formFieldsSchema`. */
  formFields: jsonb('form_fields').$type<FormFields>().notNull().default({}),
  /** Server administrators manage accounts. Granted through ADMIN_EMAILS or by another admin. */
  isAdmin: boolean('is_admin').notNull().default(false),
  /** A disabled account cannot sign in; its sessions are ended when it is disabled. */
  disabledAt: timestamp('disabled_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});
export const sessions = pgTable(
  'sessions',
  {
    tokenHash: text('token_hash').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (table) => [index('sessions_expiry_idx').on(table.expiresAt)],
);
export const boards = pgTable('boards', {
  id: uuid().primaryKey(),
  name: text().notNull(),
  revision: integer().notNull().default(0),
  /**
   * Change sets are complete from this revision on. Pruning task tombstones raises it; a client
   * whose revision is older receives the full board instead of the changes.
   */
  historyFrom: integer('history_from').notNull().default(0),
});
export const memberships = pgTable(
  'memberships',
  {
    boardId: uuid('board_id')
      .notNull()
      .references(() => boards.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: text({ enum: ['owner', 'member'] }).notNull(),
    viewMode: text('view_mode', { enum: ['board', 'lanes'] }),
    /** This member's own order of the board's swimlanes (member IDs); null keeps the default. */
    laneOrder: jsonb('lane_order').$type<string[]>(),
  },
  (table) => [
    primaryKey({ columns: [table.boardId, table.userId] }),
    index('memberships_user_idx').on(table.userId),
  ],
);
export const columns = pgTable(
  'columns',
  {
    id: uuid().primaryKey(),
    boardId: uuid('board_id')
      .notNull()
      .references(() => boards.id, { onDelete: 'cascade' }),
    name: text().notNull(),
    position: integer().notNull(),
    /** `done`: tasks in this column count as completed. At most one per board. */
    role: text({ enum: ['done'] }),
  },
  (table) => [
    uniqueIndex('columns_board_position_idx').on(table.boardId, table.position),
    uniqueIndex('columns_board_done_idx')
      .on(table.boardId)
      .where(sql`${table.role} = 'done'`),
  ],
);
export const tasks = pgTable(
  'tasks',
  {
    id: uuid().primaryKey(),
    boardId: uuid('board_id')
      .notNull()
      .references(() => boards.id, { onDelete: 'cascade' }),
    title: text().notNull(),
    description: text().notNull(),
    columnId: uuid('column_id')
      .notNull()
      .references(() => columns.id),
    assigneeId: uuid('assignee_id').references(() => users.id),
    position: text().notNull(),
    version: uuid().notNull(),
    fieldVersions: jsonb('field_versions').$type<FieldVersions>().notNull(),
    /** IDs of the board's labels on this task. */
    labels: jsonb().$type<string[]>().notNull().default([]),
    dueDate: date('due_date', { mode: 'string' }),
    /** The board revision of this task's last change. */
    revision: integer().notNull().default(0),
  },
  (table) => [index('tasks_board_revision_idx').on(table.boardId, table.revision)],
);
/** Records deleted tasks, so a change set can tell clients which tasks to remove. */
export const taskTombstones = pgTable(
  'task_tombstones',
  {
    boardId: uuid('board_id')
      .notNull()
      .references(() => boards.id, { onDelete: 'cascade' }),
    taskId: uuid('task_id').notNull(),
    revision: integer().notNull(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.boardId, table.taskId] }),
    index('task_tombstones_board_revision_idx').on(table.boardId, table.revision),
    index('task_tombstones_deleted_idx').on(table.deletedAt),
  ],
);
export const operations = pgTable(
  'operations',
  {
    id: uuid().primaryKey(),
    boardId: uuid('board_id')
      .notNull()
      .references(() => boards.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    receipt: jsonb().$type<Receipt>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('operations_board_idx').on(table.boardId),
    index('operations_created_idx').on(table.createdAt),
  ],
);
/**
 * Single-use links that add an account to a board. Only a hash of the token is stored; the link
 * itself is shown once to the owner who created it.
 */
export const invitations = pgTable(
  'invitations',
  {
    id: uuid().primaryKey(),
    tokenHash: text('token_hash').notNull().unique(),
    boardId: uuid('board_id')
      .notNull()
      .references(() => boards.id, { onDelete: 'cascade' }),
    invitedBy: uuid('invited_by')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** When set, only an account with this (lowercase) email can accept. */
    email: text(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    acceptedAt: timestamp('accepted_at', { withTimezone: true }),
    acceptedBy: uuid('accepted_by').references(() => users.id, { onDelete: 'set null' }),
  },
  (table) => [
    index('invitations_board_idx').on(table.boardId),
    index('invitations_expiry_idx').on(table.expiresAt),
  ],
);
/** Single-use links, created by an administrator, that let an account set a new password. */
export const passwordResets = pgTable(
  'password_resets',
  {
    id: uuid().primaryKey(),
    tokenHash: text('token_hash').notNull().unique(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
  },
  (table) => [
    index('password_resets_user_idx').on(table.userId),
    index('password_resets_expiry_idx').on(table.expiresAt),
  ],
);
/** A board's labels, in display order. Tasks refer to them by ID. */
export const labels = pgTable(
  'labels',
  {
    id: uuid().primaryKey(),
    boardId: uuid('board_id')
      .notNull()
      .references(() => boards.id, { onDelete: 'cascade' }),
    name: text().notNull(),
    color: text().$type<LabelColor>().notNull(),
    position: integer().notNull(),
  },
  (table) => [index('labels_board_idx').on(table.boardId)],
);
