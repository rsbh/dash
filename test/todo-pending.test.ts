import { describe, expect, test } from 'bun:test';
import { PendingList } from '../src/widgets/todo/pending.js';
import { changes, type TodoItem } from '../src/widgets/todo/store.js';

const item = (id: string, status: TodoItem['status'] = 'todo'): TodoItem => ({
  id,
  text: id,
  status,
  created: '2026-12-14T00:00:00.000Z',
});
const statuses = (list: TodoItem[]) => list.map((i) => `${i.id}:${i.status}`);

describe('the list keys act on', () => {
  test('writes in flight are applied on top, in order', () => {
    const pending = new PendingList([item('A'), item('B'), item('C')]);
    const removeA = changes.remove('A');
    const removeC = changes.remove('C');
    pending.sent(removeA);
    pending.sent(removeC);
    expect(statuses(pending.current())).toEqual(['B:todo']);
    // The first write ends: the file as written, then the second still on top.
    pending.settled(removeA, [item('B'), item('C')]);
    expect(statuses(pending.current())).toEqual(['B:todo']);
    pending.settled(removeC, [item('B')]);
    expect(statuses(pending.current())).toEqual(['B:todo']);
  });

  test('a reload that already holds a write in flight does not apply it twice', () => {
    const pending = new PendingList([item('A'), item('B')]);
    const advanceA = changes.advance('A');
    pending.sent(advanceA);
    expect(statuses(pending.current())).toEqual(['A:doing', 'B:todo']);
    // The file was published before the write finished; a refresh read it.
    pending.loaded([item('A', 'doing'), item('B')]);
    expect(statuses(pending.current())).toEqual(['A:doing', 'B:todo']);
    pending.settled(advanceA, [item('A', 'doing'), item('B')]);
    pending.loaded([item('A', 'doing'), item('B', 'done')]);
    expect(statuses(pending.current())).toEqual(['A:doing', 'B:done']);
  });

  test('a failed write is dropped, and in memory each change builds on the last', () => {
    const pending = new PendingList([item('A'), item('B')]);
    const removeA = changes.remove('A');
    pending.sent(removeA);
    pending.settled(removeA);
    expect(statuses(pending.current())).toEqual(['A:todo', 'B:todo']);
    pending.apply(changes.remove('A'));
    expect(statuses(pending.apply(changes.remove('B')))).toEqual([]);
  });
});
