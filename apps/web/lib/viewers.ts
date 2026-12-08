import { Role, type ViewerAccountError, type ViewerDto } from '@omnarr/contracts';

import { MIN_PASSWORD } from './password';

export const viewersOnly = (accounts: readonly ViewerDto[]): ViewerDto[] => accounts.filter((account) => account.role === Role.enum.viewer);

export type ViewerField = 'username' | 'password';
export type ViewerValues = Record<ViewerField, string>;
export type ViewerFormTarget = { kind: 'add'; initialUsername?: string } | { kind: 'rename' | 'reset'; viewer: ViewerDto };
export type ViewerDialog = ViewerFormTarget | { kind: 'delete'; viewer: ViewerDto };

export type ViewerForm = {
  title: string;
  description: string;
  fields: readonly ViewerField[];
  submit: { label: string; icon: string };
};

export function initialViewerValues(target: ViewerFormTarget): ViewerValues {
  switch (target.kind) {
    case 'add':
      return { username: target.initialUsername ?? '', password: '' };
    case 'rename':
      return { username: target.viewer.username, password: '' };
    case 'reset':
      return { username: '', password: '' };
  }
}

export function focusViewerPassword(target: ViewerFormTarget): boolean {
  return target.kind === 'reset' || (target.kind === 'add' && Boolean(target.initialUsername));
}

export function viewerForm(target: ViewerFormTarget): ViewerForm {
  switch (target.kind) {
    case 'add':
      return {
        title: 'Add viewer',
        description: "They sign in with this username and password. There's no email: hand the password over yourself.",
        fields: ['username', 'password'],
        submit: { label: 'Add viewer', icon: 'i-lucide-user-plus' },
      };
    case 'rename':
      return {
        title: `Rename ${target.viewer.username}`,
        description: 'They sign in with the new name from now on. They stay signed in, and keep their resume points.',
        fields: ['username'],
        submit: { label: 'Rename', icon: 'i-lucide-pencil' },
      };
    case 'reset':
      return {
        title: `Reset ${target.viewer.username}'s password`,
        description: "They're signed out everywhere within seconds and sign in again with the new password.",
        fields: ['password'],
        submit: { label: 'Reset password', icon: 'i-lucide-key-round' },
      };
  }
}

export const deleteViewerConfirm = (viewer: Pick<ViewerDto, 'username'>) => ({
  title: `Delete ${viewer.username}?`,
  description: "Their watched marks and resume points go too. They're signed out everywhere within seconds.",
  confirm: `Delete ${viewer.username}`,
});

const EMPTY_FIELD: Record<ViewerField, string> = { username: 'Enter a username.', password: 'Enter a password.' };

export type ViewerFieldErrors = Partial<Record<ViewerField, string>>;

export function emptyFieldErrors(values: ViewerValues, fields: readonly ViewerField[]): ViewerFieldErrors {
  return Object.fromEntries(fields.filter((field) => values[field] === '').map((field) => [field, EMPTY_FIELD[field]]));
}

export type ViewerRefusal = { field: ViewerField; text: string } | { gone: string };

export function viewerRefusal(error: ViewerAccountError): ViewerRefusal {
  switch (error) {
    case 'usernameTaken':
      return { field: 'username', text: 'That username is already taken.' };
    case 'invalidUsername':
      return { field: 'username', text: 'Use 3–30 letters, digits, _ or .' };
    case 'weakPassword':
      return { field: 'password', text: `Use at least ${MIN_PASSWORD} characters.` };
    case 'notFound':
    case 'notAViewer':
      return { gone: 'That viewer no longer exists.' };
  }
}

export const VIEWERS_COPY = {
  intro: 'Viewers sign in to watch, and see nothing else of omnarr. Each keeps their own resume points and watched marks.',
  empty: {
    title: 'No viewers yet',
    description: 'Add someone who only watches: they get the Player and nothing else. You hand them their password yourself.',
  },
  loadError: "The viewers couldn't be loaded.",
  failed: "That didn't go through. Try again.",
} as const;

const ADDED_DATE_FORMAT = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

export const formatAddedDate = (date: Date): string => ADDED_DATE_FORMAT.format(date);

export const addedOn = (viewer: Pick<ViewerDto, 'createdAt'>, format: (date: Date) => string = formatAddedDate) =>
  `Added ${format(new Date(viewer.createdAt))}`;
