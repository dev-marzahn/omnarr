import { ViewerAccountError } from '@omnarr/contracts';
import { describe, expect, test } from 'vite-plus/test';

import {
  addedOn,
  deleteViewerConfirm,
  emptyFieldErrors,
  focusViewerPassword,
  initialViewerValues,
  viewerForm,
  viewerRefusal,
  viewersOnly,
} from '../lib/viewers';

const maya = { id: 'u1', username: 'maya', role: 'viewer', createdAt: 0 } as const;

describe('viewersOnly', () => {
  test('the list leaves out the Admin account', () => {
    const account = (username: string, role: 'admin' | 'viewer') => ({ id: username, username, role, createdAt: 0 });
    expect(viewersOnly([account('admin', 'admin'), account('maya', 'viewer')]).map((viewer) => viewer.username)).toEqual(['maya']);
  });
});

describe('viewerForm', () => {
  test('Add asks for a username and a password', () => {
    expect(viewerForm({ kind: 'add' })).toMatchObject({ title: 'Add viewer', fields: ['username', 'password'], submit: { label: 'Add viewer' } });
  });

  test('Rename names the Viewer and asks only for the username', () => {
    expect(viewerForm({ kind: 'rename', viewer: maya })).toMatchObject({ title: 'Rename maya', fields: ['username'], submit: { label: 'Rename' } });
  });

  test('Reset names the Viewer and asks only for the password', () => {
    expect(viewerForm({ kind: 'reset', viewer: maya })).toMatchObject({
      title: "Reset maya's password",
      fields: ['password'],
      submit: { label: 'Reset password' },
    });
  });

  test('initialViewerValues and focusViewerPassword prefill username and focus password when adding from a suggestion', () => {
    expect(initialViewerValues({ kind: 'add' })).toEqual({ username: '', password: '' });
    expect(focusViewerPassword({ kind: 'add' })).toBe(false);
    expect(initialViewerValues({ kind: 'add', initialUsername: 'Anna' })).toEqual({ username: 'Anna', password: '' });
    expect(focusViewerPassword({ kind: 'add', initialUsername: 'Anna' })).toBe(true);
    expect(initialViewerValues({ kind: 'rename', viewer: maya })).toEqual({ username: 'maya', password: '' });
    expect(focusViewerPassword({ kind: 'rename', viewer: maya })).toBe(false);
    expect(initialViewerValues({ kind: 'reset', viewer: maya })).toEqual({ username: '', password: '' });
    expect(focusViewerPassword({ kind: 'reset', viewer: maya })).toBe(true);
  });
});

test('Delete names the Viewer in its title and its button', () => {
  expect(deleteViewerConfirm(maya)).toMatchObject({ title: 'Delete maya?', confirm: 'Delete maya' });
});

describe('emptyFieldErrors', () => {
  test("each empty field the form asks for says what to enter; fields it doesn't ask for say nothing", () => {
    expect(emptyFieldErrors({ username: '', password: '' }, ['username', 'password'])).toEqual({
      username: 'Enter a username.',
      password: 'Enter a password.',
    });
    expect(emptyFieldErrors({ username: 'maya', password: '' }, ['username'])).toEqual({});
    expect(emptyFieldErrors({ username: '', password: 'secret12' }, ['password'])).toEqual({});
  });
});

describe('viewerRefusal', () => {
  test('a refused username or password shows on its field', () => {
    expect(viewerRefusal('usernameTaken')).toEqual({ field: 'username', text: 'That username is already taken.' });
    expect(viewerRefusal('invalidUsername')).toMatchObject({ field: 'username' });
    expect(viewerRefusal('weakPassword')).toEqual({ field: 'password', text: 'Use at least 8 characters.' });
  });

  test('a Viewer removed meanwhile closes the dialog with a note', () => {
    expect(viewerRefusal('notFound')).toEqual({ gone: 'That viewer no longer exists.' });
    expect(viewerRefusal('notAViewer')).toEqual({ gone: 'That viewer no longer exists.' });
  });

  test('every refusal the backend can send has words', () => {
    for (const error of ViewerAccountError.options) expect(viewerRefusal(error)).toBeDefined();
  });
});

test('addedOn formats the creation date', () => {
  const format = (date: Date) => date.toISOString().slice(0, 10);
  expect(addedOn({ createdAt: Date.UTC(2026, 10, 12, 12) }, format)).toBe('Added 2026-11-12');
});
