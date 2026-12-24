import { z } from 'zod';
import { generateKeyBetween } from 'fractional-indexing';

export const credentialsSchema = z.object({
  email: z
    .email()
    .max(254)
    .transform((value) => value.toLowerCase()),
  password: z.string().min(12).max(128),
});
/** The secret part of an invitation link (`/invite/<token>`). */
export const invitationTokenSchema = z.string().regex(/^[0-9a-f]{64}$/, 'Invalid invitation link.');
export const registrationSchema = credentialsSchema.extend({
  name: z.string().trim().min(1).max(80),
  /** Joins that board on registration; also allows registering while registration is closed. */
  invitation: invitationTokenSchema.optional(),
});
export const invitationRequestSchema = z
  .object({ email: credentialsSchema.shape.email.optional() })
  .strict();
/** Days an invitation link stays valid. */
export const INVITATION_DAYS = 7;
/** A pending invitation, as its board's owner sees it. */
export interface InvitationSummary {
  id: string;
  email: string | null;
  invitedBy: string;
  createdAt: string;
  expiresAt: string;
}
/** A newly created invitation: the token is returned only this once. */
export interface CreatedInvitation extends InvitationSummary {
  token: string;
}
/** What an invitation link shows before it is accepted. */
export interface InvitationPreview {
  boardName: string;
  invitedBy: string;
  email: string | null;
  expiresAt: string;
}
export const boardNameSchema = z.object({ name: z.string().trim().min(1).max(100) });
export const idSchema = z.uuid();
/** The most columns a board can have. */
export const COLUMN_LIMIT = 12;
/**
 * A board's complete column list, in order. Columns not listed are removed; the tasks in a
 * removed column move to the column given in `moveTasks`. New columns carry a new ID.
 */
export const columnLayoutSchema = z
  .object({
    columns: z
      .array(
        z
          .object({
            id: idSchema,
            name: z.string().trim().min(1).max(40),
            done: z.boolean().optional(),
          })
          .strict(),
      )
      .min(1, 'A board needs at least one column.')
      .max(COLUMN_LIMIT, `A board can have at most ${COLUMN_LIMIT} columns.`)
      .refine(
        (columns) => new Set(columns.map((column) => column.id)).size === columns.length,
        'Each column must appear once.',
      )
      .refine(
        (columns) =>
          new Set(columns.map((column) => column.name.toLocaleLowerCase())).size === columns.length,
        'Column names must be different.',
      )
      .refine(
        (columns) => columns.filter((column) => column.done).length <= 1,
        'Only one column can be the done column.',
      ),
    moveTasks: z.record(idSchema, idSchema).default({}),
  })
  .strict();
export type ColumnLayout = z.input<typeof columnLayoutSchema>;
const boardViewSchema = z.enum(['board', 'lanes']);
export type BoardView = z.infer<typeof boardViewSchema>;
const layoutPreferencesSchema = z.object({
  sidebarCollapsed: z.boolean().nullable(),
  boardViews: z.record(idSchema, boardViewSchema),
});
export type LayoutPreferences = z.infer<typeof layoutPreferencesSchema>;
const changedSomething = (changes: object) =>
  Object.entries(changes).some(
    ([field, value]) =>
      value !== undefined &&
      ((field !== 'boardViews' &&
        field !== 'shortcuts' &&
        field !== 'laneOrders' &&
        field !== 'formFields') ||
        Object.keys(value as object).length > 0),
  );
const preferenceFields = {
  sidebarCollapsed: z.boolean().optional(),
  boardViews: z
    .record(idSchema, boardViewSchema)
    .refine((views) => Object.keys(views).length <= 500, 'Too many board preferences.')
    .optional(),
};
export const layoutChangesSchema = z
  .object(preferenceFields)
  .strict()
  .refine(changedSomething, 'Choose a layout preference to save.');

/** Board actions with a single-key shortcut. Arrow keys always navigate as well. */
export const SHORTCUT_ACTIONS = [
  'left',
  'down',
  'up',
  'right',
  'add',
  'advance',
  'moveLeft',
  'moveDown',
  'moveUp',
  'moveRight',
  'search',
  'help',
  'delete',
  'undo',
] as const;
export type ShortcutAction = (typeof SHORTCUT_ACTIONS)[number];
export const DEFAULT_SHORTCUTS: Record<ShortcutAction, string> = {
  left: 'h',
  down: 'j',
  up: 'k',
  right: 'l',
  add: 'q',
  advance: 'd',
  moveLeft: 'H',
  moveDown: 'J',
  moveUp: 'K',
  moveRight: 'L',
  search: '/',
  help: '?',
  delete: 'D',
  undo: 'u',
};
/**
 * One printable character; a capital letter means Shift+letter. Space is not a shortcut.
 */
const shortcutKeySchema = z.string().regex(/^\S$/u, 'A shortcut is a single key.');
/**
 * Choices that differ from the defaults: a key, or null for turned off. A missing action uses
 * its default. Each action merges on its own, like board views.
 */
export const shortcutsSchema = z.preprocess(
  // Actions that no longer exist (like nextBoard, from older versions) are ignored.
  (value) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(
          Object.entries(value).filter(([action]) =>
            (SHORTCUT_ACTIONS as readonly string[]).includes(action),
          ),
        )
      : value,
  z.partialRecord(z.enum(SHORTCUT_ACTIONS), shortcutKeySchema.nullable()),
);
export type Shortcuts = z.infer<typeof shortcutsSchema>;

/** Optional fields of the task form, which each person can hide. */
export const FORM_FIELDS = ['status', 'assignee', 'dueDate'] as const;
export type FormField = (typeof FORM_FIELDS)[number];
/** Fields set to false are hidden; missing ones are shown. Each field merges on its own. */
const formFieldsSchema = z.partialRecord(z.enum(FORM_FIELDS), z.boolean());
export type FormFields = z.infer<typeof formFieldsSchema>;

/** The longest Vim configuration file, in characters. */
export const VIM_CONFIG_LIMIT = 20_000;

/**
 * Each person's own order of a board's members, and so of its swimlanes: member IDs, first at
 * the top. Members missing from it (new ones, for example) follow in the board's order.
 */
const laneOrderSchema = z
  .array(idSchema)
  .max(1000)
  .refine((ids) => new Set(ids).size === ids.length, 'Each member can appear only once.');
const laneOrdersSchema = z.record(idSchema, laneOrderSchema);
export type LaneOrders = z.infer<typeof laneOrdersSchema>;

/** The board's members in this person's order. */
export function orderMembers<M extends { id: string }>(members: M[], order: string[] = []) {
  const rank = new Map(order.map((id, index) => [id, index]));
  return members
    .map((member, index) => ({ member, index }))
    .sort(
      (a, b) =>
        (rank.get(a.member.id) ?? order.length + a.index) -
        (rank.get(b.member.id) ?? order.length + b.index),
    )
    .map(({ member }) => member);
}

/**
 * One per-user document for preferences that follow the account across devices. To add one,
 * add it here and in `preferenceChangesSchema`, store it on the server, and the client's
 * pending-change sync picks it up.
 */
export const accountPreferencesSchema = layoutPreferencesSchema.extend({
  tipsDismissed: z.boolean(),
  // Servers before lane orders, and caches written by earlier versions, have none.
  laneOrders: laneOrdersSchema.default({}),
  /** Vim keys in task titles and descriptions, and the account's configuration file for them. */
  vimMode: z.boolean().default(false),
  vimConfig: z.string().max(VIM_CONFIG_LIMIT).default(''),
  formFields: formFieldsSchema.default({}),
  // Servers before shortcuts, and caches written by earlier versions, have none.
  shortcuts: shortcutsSchema.default({}),
});
export type AccountPreferences = z.infer<typeof accountPreferencesSchema>;
export const preferenceChangesSchema = z
  .object({
    ...preferenceFields,
    // Dismissal is permanent: a stale device can never turn tips back on.
    tipsDismissed: z.literal(true).optional(),
    shortcuts: shortcutsSchema.optional(),
    laneOrders: laneOrdersSchema
      .refine((orders) => Object.keys(orders).length <= 500, 'Too many board preferences.')
      .optional(),
    vimMode: z.boolean().optional(),
    vimConfig: z.string().max(VIM_CONFIG_LIMIT).optional(),
    formFields: formFieldsSchema.optional(),
  })
  .strict()
  .refine(changedSomething, 'Choose a preference to save.');
export type PreferenceChanges = z.infer<typeof preferenceChangesSchema>;

export interface User {
  id: string;
  name: string;
  email: string;
}
/** The signed-in account, as the account itself sees it. */
export interface Account extends User {
  admin: boolean;
}
export const accountNameSchema = z.object({ name: z.string().trim().min(1).max(80) }).strict();
/** Confirms a sensitive change; checked against the stored password. */
const currentPassword = z.string().min(1, 'Enter your current password.').max(128);
export const emailChangeSchema = z
  .object({ email: credentialsSchema.shape.email, password: currentPassword })
  .strict();
export const passwordChangeSchema = z
  .object({ currentPassword, newPassword: credentialsSchema.shape.password })
  .strict();
export const passwordResetSchema = z
  .object({ password: credentialsSchema.shape.password })
  .strict();
export const adminUserChangeSchema = z
  .object({ admin: z.boolean().optional(), disabled: z.boolean().optional() })
  .strict()
  .refine(
    (change) => change.admin !== undefined || change.disabled !== undefined,
    'Choose a change.',
  );
/** Hours a password-reset link stays valid. */
export const PASSWORD_RESET_HOURS = 24;
/** An account as server administrators see it. */
export interface AdminUser extends Account {
  disabled: boolean;
  createdAt: string;
  /** Boards the account belongs to. */
  boards: number;
}
export interface PasswordResetLink {
  token: string;
  expiresAt: string;
}
export interface Member extends User {
  role: 'owner' | 'member';
}
export interface Column {
  id: string;
  name: string;
  position: number;
  /** Tasks in this column count as completed. At most one column per board. */
  done: boolean;
}
export interface BoardSummary {
  id: string;
  name: string;
  role: 'owner' | 'member';
}

/** Colors a label can have; the client maps each to a light and a dark theme color. */
export const LABEL_COLORS = [
  'gray',
  'red',
  'orange',
  'yellow',
  'green',
  'teal',
  'blue',
  'purple',
  'pink',
] as const;
export type LabelColor = (typeof LABEL_COLORS)[number];
export interface Label {
  id: string;
  name: string;
  color: LabelColor;
}
/** The most labels a board can define. */
export const LABEL_LIMIT = 20;
/** A board's complete label list, in display order. Labels not listed are removed. */
export const labelSetSchema = z
  .object({
    labels: z
      .array(
        z
          .object({
            id: idSchema,
            name: z.string().trim().min(1).max(30),
            color: z.enum(LABEL_COLORS),
          })
          .strict(),
      )
      .max(LABEL_LIMIT, `A board can have at most ${LABEL_LIMIT} labels.`)
      .refine(
        (labels) => new Set(labels.map((label) => label.id)).size === labels.length,
        'Each label must appear once.',
      )
      .refine(
        (labels) =>
          new Set(labels.map((label) => label.name.toLocaleLowerCase())).size === labels.length,
        'Label names must be different.',
      ),
  })
  .strict();
export type LabelSet = z.input<typeof labelSetSchema>;

const labelIdsSchema = z
  .array(idSchema)
  .max(LABEL_LIMIT)
  .refine((ids) => new Set(ids).size === ids.length, 'Each label can be added once.');
/** A calendar date (YYYY-MM-DD), without a time or time zone. */
const dueDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-12-31.')
  .refine((value) => {
    const date = new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
  }, 'This date does not exist.');

const taskFieldShape = {
  title: z.string().trim().min(1).max(200),
  description: z.string().max(10_000),
  columnId: idSchema,
  assigneeId: idSchema.nullable(),
  position: z
    .string()
    .min(1)
    .max(200)
    .regex(/^[0-9A-Za-z]+$/)
    .refine((value) => {
      try {
        generateKeyBetween(value, null);
        return true;
      } catch {
        return false;
      }
    }, 'Invalid task ordering key.'),
  labels: labelIdsSchema,
  dueDate: dueDateSchema.nullable(),
};
/**
 * A task's fields. Labels and the due date were added later: clients from before then create
 * tasks without them, which get none.
 */
export const taskFieldsSchema = z.object({
  ...taskFieldShape,
  labels: labelIdsSchema.default([]),
  dueDate: dueDateSchema.nullable().default(null),
});
/** Changed fields of an update: only what is given, without defaults. */
const taskChangesSchema = z.object(taskFieldShape).partial().strict();
export type TaskFields = z.output<typeof taskFieldsSchema>;
type Field = keyof TaskFields;
export type FieldVersions = Record<Field, string>;
export interface Task extends TaskFields {
  id: string;
  version: string;
  fieldVersions: FieldVersions;
}
export interface BoardSnapshot {
  id: string;
  name: string;
  revision: number;
  columns: Column[];
  members: Member[];
  /** Missing in boards cached before labels existed; read it as `labelsOf(board)`. */
  labels: Label[];
  tasks: Task[];
}
/** A board's labels; boards cached by earlier versions have none. */
export const labelsOf = (board: Pick<BoardSnapshot, 'labels'>): Label[] => board.labels ?? [];
/** A task's labels; tasks cached by earlier versions have none. */
export const taskLabels = (task: Pick<Task, 'labels'>): string[] => task.labels ?? [];

const updateSchema = z
  .object({
    id: idSchema,
    type: z.literal('update'),
    taskId: idSchema,
    changes: taskChangesSchema,
    expected: z
      .object({
        title: idSchema.optional(),
        description: idSchema.optional(),
        columnId: idSchema.optional(),
        assigneeId: idSchema.optional(),
        position: idSchema.optional(),
        labels: idSchema.optional(),
        dueDate: idSchema.optional(),
      })
      .strict(),
  })
  .superRefine((operation, context) => {
    const fields = Object.keys(operation.changes);
    if (
      !fields.length ||
      fields.length !== Object.keys(operation.expected).length ||
      fields.some((field) => !operation.expected[field as Field])
    ) {
      context.addIssue({
        code: 'custom',
        message: 'Every changed field must have an expected version.',
      });
    }
  });

export const operationSchema = z.discriminatedUnion('type', [
  z.object({ id: idSchema, type: z.literal('create'), taskId: idSchema, task: taskFieldsSchema }),
  updateSchema,
  z.object({
    id: idSchema,
    type: z.literal('delete'),
    taskId: idSchema,
    expectedVersion: idSchema,
  }),
]);
export type Operation = z.infer<typeof operationSchema>;
export interface Receipt {
  operationId: string;
  status: 'applied' | 'conflict' | 'rejected';
  message?: string;
}

/** The most operations one batch request may carry. */
export const OPERATION_BATCH_LIMIT = 100;
export const operationBatchSchema = z
  .object({
    operations: z.array(operationSchema).min(1).max(OPERATION_BATCH_LIMIT),
    /** The client's cached revision. When given, the reply carries changes since it. */
    since: z.number().int().min(0).optional(),
  })
  .strict();
/** A full board read. `reset` means the server's history is older than the client's cache. */
export type BoardRead = BoardSnapshot & { reset?: true };

/**
 * Everything that changed on a board after revision `since`: tasks changed or created since
 * then (in full) and the IDs of tasks deleted since then. The board name, columns, and members
 * are small and always included. Apply it only to a cached board at exactly `since`.
 */
export interface BoardChanges {
  kind: 'changes';
  id: string;
  since: number;
  revision: number;
  name: string;
  columns: Column[];
  members: Member[];
  labels: Label[];
  tasks: Task[];
  deletedTaskIds: string[];
}
/** A board read with `changes=1`: changes since the client's revision, or the full board. */
export type BoardUpdate = BoardRead | BoardChanges;

/** Receipts in request order, and the board after all of them (in full, or as changes). */
export type BatchResult = { receipts: Receipt[] } & (
  { snapshot: BoardRead } | { changes: BoardChanges }
);

/** Progress of a set of tasks against the board's done column (none: no done column). */
export interface Progress {
  done: number;
  total: number;
}
export function progressOf(
  columns: Column[],
  tasks: Pick<Task, 'columnId'>[],
): Progress | undefined {
  const doneColumn = columns.find((column) => column.done);
  if (!doneColumn) return undefined;
  return {
    done: tasks.filter((task) => task.columnId === doneColumn.id).length,
    total: tasks.length,
  };
}

/** Applies a change set to the board it was computed against. */
export function applyChanges(board: BoardSnapshot, changes: BoardChanges): BoardSnapshot {
  const changed = new Map(changes.tasks.map((task) => [task.id, task]));
  const deleted = new Set(changes.deletedTaskIds);
  // A deleted task ID can be created again later; the changed task then wins.
  const kept = board.tasks.filter((task) => !changed.has(task.id) && !deleted.has(task.id));
  return {
    id: board.id,
    name: changes.name,
    revision: changes.revision,
    columns: changes.columns,
    members: changes.members,
    labels: changes.labels ?? labelsOf(board),
    tasks: [...kept, ...changes.tasks],
  };
}

function versionsFor(id: string): FieldVersions {
  return {
    title: id,
    description: id,
    columnId: id,
    assigneeId: id,
    position: id,
    labels: id,
    dueDate: id,
  };
}

export function expectedFor(task: Task, changes: Partial<TaskFields>): Partial<FieldVersions> {
  return Object.fromEntries(
    (Object.keys(changes) as Field[]).map((field) => [field, task.fieldVersions[field]]),
  );
}

// The same projection drives optimistic UI updates and accepted server operations.
// Versions are operation IDs, so edits made offline can depend on earlier offline edits.
export function projectOperation(board: BoardSnapshot, operation: Operation): BoardSnapshot {
  if (operation.type === 'create') {
    if (board.tasks.some((task) => task.id === operation.taskId)) return board;
    return {
      ...board,
      tasks: [
        ...board.tasks,
        {
          ...operation.task,
          id: operation.taskId,
          version: operation.id,
          fieldVersions: versionsFor(operation.id),
        },
      ],
    };
  }
  if (operation.type === 'delete') {
    return { ...board, tasks: board.tasks.filter((task) => task.id !== operation.taskId) };
  }
  return {
    ...board,
    tasks: board.tasks.map((task) =>
      task.id !== operation.taskId
        ? task
        : {
            ...task,
            ...operation.changes,
            version: operation.id,
            fieldVersions: {
              ...task.fieldVersions,
              ...Object.fromEntries(
                Object.keys(operation.changes).map((field) => [field, operation.id]),
              ),
            },
          },
    ),
  };
}

export function evaluateOperation(board: BoardSnapshot, operation: Operation): Receipt {
  const result = (status: Receipt['status'], message?: string): Receipt => ({
    operationId: operation.id,
    status,
    message,
  });
  const task = board.tasks.find((item) => item.id === operation.taskId);
  if (operation.type === 'create' && task) return result('rejected', 'This task already exists.');
  if (operation.type !== 'create' && !task)
    return result('rejected', 'This task has been deleted.');
  const changes =
    operation.type === 'create'
      ? operation.task
      : operation.type === 'update'
        ? operation.changes
        : {};
  if (changes.columnId && !board.columns.some((column) => column.id === changes.columnId)) {
    return result('rejected', 'The destination column no longer exists.');
  }
  if (changes.assigneeId && !board.members.some((member) => member.id === changes.assigneeId)) {
    return result('rejected', 'The assignee is not a board member.');
  }
  const labels = new Set(labelsOf(board).map((label) => label.id));
  if (changes.labels?.some((id) => !labels.has(id))) {
    return result('rejected', 'A label on this task no longer exists.');
  }
  if (
    operation.type === 'update' &&
    task &&
    (Object.keys(operation.changes) as Field[]).some(
      (field) => task.fieldVersions[field] !== operation.expected[field],
    )
  ) {
    return result(
      'conflict',
      'Someone else changed the same field. Your proposed change is saved below.',
    );
  }
  if (operation.type === 'delete' && task?.version !== operation.expectedVersion) {
    return result(
      'conflict',
      'This task changed before it could be deleted. Review it before deleting again.',
    );
  }
  return result('applied');
}

// Use binary ordering, not localeCompare: fractional indexing uses a base-62 alphabet.
export function compareTasks(a: Task, b: Task): number {
  return a.position < b.position
    ? -1
    : a.position > b.position
      ? 1
      : a.id < b.id
        ? -1
        : a.id > b.id
          ? 1
          : 0;
}
