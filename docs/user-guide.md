# User guide

## Boards and members

Create an account and your first board. To share it, open the **Team** button: add a teammate who already has an account by email, or create an invite link. A link adds one person within 7 days, including someone who still needs to create an account (also while registration is closed). It can be limited to one email address, and pending links can be revoked. The app does not send email; share the link yourself. All board members can edit tasks.

The **Team** button opens the board settings, organized in tabs: **Members** (with invite links), **Columns** and **Labels** (owner only), **Shortcuts**, and **General** (name, leaving, deleting). The owner can rename the board, add and remove members, make another member the owner, and delete the board; other members can leave it. A removed member's tasks become unassigned. A board that is deleted, or that a member no longer belongs to, disappears from their devices at the next synchronization; their unsynchronized changes to it are kept in browser storage but are no longer sent. Each board has exactly one owner, who must hand the board over before leaving.

New boards start with Backlog, Doing, Review, and Done. In the board settings, the owner can rename, reorder, add, and remove columns (up to 12). The first column is where new tasks start (**q** by default), and **d** moves a task one column to the right; no feature depends on column names. One column can be marked as the done column (new boards use Done). Tasks in it count as completed: the board toolbar shows a progress bar, the sidebar shows done/total for each downloaded board, and swimlanes show open and done tasks per person. The done column is only as tall as the other columns: it shows the tasks that fit, then **Show more** (20 more), **Show all tasks**, and **Show less**, per lane in swimlane view. Without a done column, progress is hidden.

## Labels and due dates

The owner defines a board's labels (name and color) in its settings; every member can add them to tasks in the task editor, also offline. Removing a label takes it off its tasks. Tasks can have a due date: cards show it, highlighted when due today or overdue (tasks in the done column are never overdue). The toolbar filter shows overdue tasks, tasks due within 7 days, or the tasks with one label; it combines with search. Labels and due dates synchronize like other task fields, so offline edits merge per field and competing edits go to review. Tasks in a removed column move to a column the owner chooses, after its own tasks. Moving them counts as a change, so an offline edit that would move a task back conflicts instead, while unrelated edits still merge. A task queued offline in a removed column is kept for review.

## Interface and settings

- The header shows the selected board name and synchronization status. Task counts appear beside each column.
- Drag a task from anywhere on its card, including its title, description, or assignee. Double-click anywhere on the card to open its details. With the keyboard, focus a task and press **Enter** for details, or **H / J / K / L** to move it.
- Type **+name** in a task title to assign it: `Call the bank +kim` is saved as "Call the bank", assigned to Kim. The name is a member's first name, full name (without spaces), or a unique start of one, ignoring case and accents; it overrides the assignee field. The form shows who it will be before saving. A name that fits several members or none stays in the title.
- **Settings → Task form** chooses whether the task form (adding a task, or opening one with a double-click or **Enter**) shows Status, Assignee, and Due date. Hidden fields keep their values: a new task goes to the column it was added in and to the default assignee, and an edit never clears them. The choice belongs to the account and synchronizes to its other devices.
- New tasks are assigned to you (in swimlane view, a lane's **+** uses that lane) and start with the cursor in the title: type it and press **Enter** to save. An existing task opens with the cursor at the end of its title; **Tab** moves on to the description. **Enter** saves there too; **Shift+Enter** starts a new line.
- Collapse the left sidebar into a compact workspace rail using its top button. Workspaces and **Settings** remain accessible while collapsed. On small screens, expanding the rail opens a drawer.
- Sidebar visibility is saved per user. **Board / By assignee** is saved separately for each user and each board; changing one board's layout does not change another board or a teammate's view. Both choices survive browser/application restarts and are restored on another browser after signing in. New boards start in standard board view.
- **Settings** is at the bottom of the sidebar. Choose **Light** or **Dark** appearance; the initial theme follows the device preference.
- Swimlane cards omit the assignee name and avatar because the lane already identifies the person. Standard board cards always display their assignee.
- New users see **five short board tips**, one at a time: the first points to **?** (all keyboard shortcuts and the main explanations), the others introduce adding tasks, moving between tasks, dragging, and swimlanes and offline use, with the keys each person has chosen. A tip counts as seen once it has been on screen for a second and does not repeat after reloading or on another board. Dismissing tips or finishing the tutorial permanently disables them for that user account, including other boards, browsers, and devices.
- Sidebar visibility, board views, swimlane order, keyboard shortcuts, the task form, and Vim mode belong to your account: changes work offline and synchronize to your other devices. The theme stays local to each browser.
- On touch devices, tap a task to open it, swipe across cards to scroll, and long-press a card to drag. Mouse users keep whole-card dragging and double-click editing.
- **Settings → Offline access** shows downloaded boards, app-cache readiness, storage protection, and available application updates.

## Keyboard shortcuts

| Keys                                              | Action                                                                                                                                   |
| ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| **h / j / k / l** or **← / ↓ / ↑ / →**            | Focus a task left / down / up / right                                                                                                    |
| **q**                                             | Open a new task in the first column; use the focused task's assignee in swimlane view                                                    |
| **d**                                             | Move the focused task to the next column, keeping its assignee                                                                           |
| **/**                                             | Move to the task search                                                                                                                  |
| **?**                                             | Show all keyboard shortcuts and the main tips                                                                                            |
| **H / J / K / L** (Shift+h / j / k / l)           | Move the focused task left / down / up / right (**L** works like **d**; in swimlane view **J / K** continue into the next person's lane) |
| **Ctrl+J** / **Ctrl+K**                           | Open the next / previous board in the sidebar                                                                                            |
| **D** (Shift+d)                                   | Delete the focused task after a confirmation (**Enter** confirms)                                                                        |
| **u** / **Ctrl+R**                                | Undo / redo the last move of a task (with **d**, **H/J/K/L**, or dragging)                                                               |
| **Enter**                                         | Open the focused task's details                                                                                                          |
| **Escape** while dragging with the mouse or touch | Cancel the drag                                                                                                                          |

When no visible task is focused, any navigation key focuses the top-left task instead of stepping past it. Up/down moves between tasks in a column; left/right preserves the row where possible and skips empty columns. In swimlanes, up/down can continue to the next populated assignee row. The current task has a visible outline and is scrolled into view.

The **d** shortcut appends within the next column (the same assignee lane in swimlane view), stops at the last column, and works offline. **q** opens the task form with the first column selected. Shortcuts do not run in text fields, dropdowns, or dialogs, and do not intercept Ctrl/Alt/Meta combinations other than **Ctrl+J**, **Ctrl+K**, and **Ctrl+R**.

The keys above are defaults. In **Board settings → Shortcuts** each person can give an action another single key (letters, capital letters for Shift+letter, digits, or symbols), turn single actions or all of them off, and restore the defaults. Choosing a key that another action already has swaps the two. Arrow keys, **Enter**, and **Escape** always keep their jobs; **Space** is not a shortcut. The choices belong to the account: they apply on every board, work offline, and synchronize to the account's other devices like the other account preferences, merging per action. If two devices give one key to different actions before synchronizing, the action listed first keeps it and the editor points out the other.

## Vim mode

**Settings → Vim mode** turns on Vim keys for task titles and descriptions (CodeMirror with [@replit/codemirror-vim](https://github.com/replit/codemirror-vim): modes, motions, text objects, operators, counts, visual mode, registers, `.`, search, and `:s`). The choice and the configuration file belong to the account, work offline, and synchronize to its other devices. Touch-only devices keep the plain fields. The editor is loaded only when Vim mode is on.

- A new task starts in insert mode in the title; an existing task opens in normal mode at the end of its title.
- **Enter** in normal mode saves, and so do `:w`, `:wq`, and `:x`. `:q`, or **Escape** twice in quick succession in normal mode, closes without saving; a single Escape in normal mode does nothing. In the title, **Enter** also saves in insert mode; in the description it starts a new line.
- The configuration file is a small vimrc dialect: `"` comments, `let mapleader = " "` (any single key; leader mappings wait for the next key even when the leader, like Space or `,`, has a meaning of its own), `map`/`noremap` with `n`, `i`, `v`, and `x` variants (`<Leader>` and `<silent>` are understood), `unmap`, `mapclear`, and `set`. It can be typed in or loaded from a file; lines that cannot be used are listed with their line numbers.

## Working offline

- Boards you have opened on a device work there without a connection, including after closing and reopening the app. The first visit, new boards, and board settings need the server.
- Changes made offline are saved on the device and sent when the server is reachable again. Edits to different fields of a task merge. If two people changed the same field, your version is kept under **Changes that need your attention**, where you can apply it to the latest version or dismiss it.
- Signing out needs all changes to be synchronized or resolved first, except saved changes for boards you can no longer open.
- Signing out keeps downloaded boards in the browser, and browser storage is not encrypted. On a shared device, clear the site's storage afterwards. Clearing it also removes changes that were not synchronized.

## Install the app

Teamboard is a progressive web app. It can be installed when it is opened over HTTPS (or on localhost):

- **Android and desktop Chromium:** browser menu → **Install app** or **Add to Home screen**.
- **iPhone and iPad:** Safari → **Share** → **Add to Home Screen**.

New versions are applied from **Settings → Offline access → Update app**.
