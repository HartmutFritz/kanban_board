# Keyboard ideas

Ideas for later, not implemented. The current shortcuts are in the [user guide](user-guide.md#keyboard-shortcuts).

| Keys      | Action                                                         |
| --------- | -------------------------------------------------------------- |
| b / r / o | Create a task in a particular column                           |
| Space     | Select or deselect the focused task                            |
| x         | Cut selected tasks; if none are selected, cut the focused task |
| p         | Paste all cut tasks at the cursor                              |

If multi-selection and cut/paste are added:

- Keep focus separate from selection, for example a thick outline for the cursor and a gray background for selected tasks. Navigation must preserve the selection.
- Cutting only marks tasks until they are pasted. Escape clears the selection and cancels a cut.
- Pasting equals dragging each selected task to the destination, keeping their relative order. In swimlane view it may replace the assignee, including with Unassigned.
- Paste before the focused task, or append when the cursor is on a cell's empty space. That needs a cursor position after the last task.
- Queue a move of several tasks atomically, so a storage failure cannot leave it half done, and keep offline use, safe retries, and conflict handling.
- Add new single-key actions to `SHORTCUT_ACTIONS`, so everyone can change or turn them off (WCAG 2.1.4).
