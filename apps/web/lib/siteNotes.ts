import { Parser } from 'htmlparser2';

const KEPT_TAGS = ['b', 'i', 'ol', 'ul', 'li', 'br'] as const;
const CODE_TAGS = new Set(['script', 'style']);
const MAX_NOTE_LENGTH = 100_000;
const MAX_DEPTH = 10;

type NoteElement = { tag: (typeof KEPT_TAGS)[number]; children: NoteNode[] } | { tag: 'a'; href: string; children: NoteNode[] };
export type NoteNode = string | NoteElement;

const isWebLink = (href: string | undefined): href is string => href !== undefined && /^https?:\/\//i.test(href);

function keptElement(name: string, href: string | undefined): NoteElement | undefined {
  if (name === 'a') return isWebLink(href) ? { tag: 'a', href, children: [] } : undefined;
  const tag = KEPT_TAGS.find((kept) => kept === name);
  return tag && { tag, children: [] };
}

function appendText(nodes: NoteNode[], text: string) {
  const last = nodes.at(-1);
  if (typeof last === 'string') nodes[nodes.length - 1] = last + text;
  else nodes.push(text);
}

export function parseNote(untrustedHtml: string): NoteNode[] {
  const note: NoteNode[] = [];
  const outer: { nodes: NoteNode[]; depth: number }[] = [];
  let current = { nodes: note, depth: 0 };
  const parser = new Parser({
    onopentag(name, { href }) {
      outer.push(current);
      if (CODE_TAGS.has(name)) {
        current = { nodes: [], depth: current.depth };
        return;
      }
      const element = current.depth < MAX_DEPTH ? keptElement(name, href) : undefined;
      if (!element) return;
      current.nodes.push(element);
      current = { nodes: element.children, depth: current.depth + 1 };
    },
    ontext(text) {
      appendText(current.nodes, text);
    },
    onclosetag() {
      current = outer.pop() ?? current;
    },
  });
  parser.end(untrustedHtml.slice(0, MAX_NOTE_LENGTH));
  return note;
}

export const hasText = (nodes: NoteNode[]): boolean => nodes.some((node) => (typeof node === 'string' ? node.trim() !== '' : hasText(node.children)));

const bold = (text: string): NoteNode => ({ tag: 'b', children: [text] });
const step = (...children: NoteNode[]): NoteNode => ({ tag: 'li', children });

function linkToSite(siteLink: string): NoteNode {
  const host = URL.parse(siteLink)?.host ?? siteLink;
  return isWebLink(siteLink) ? { tag: 'a', href: siteLink, children: [host] } : host;
}

export const cookieHelp = (siteLink: string): NoteNode[] => [
  "Copy it on a computer; phone browsers don't show it.",
  {
    tag: 'ol',
    children: [
      step('Sign in at ', linkToSite(siteLink), `. Tick "Remember me" if it's there.`),
      step('Open the developer tools (', bold('F12'), ', on a Mac ', bold('⌥⌘I'), ') and their ', bold('Network'), ' tab.'),
      step('Reload the page and click the first line in the list.'),
      step('Under ', bold('Request Headers'), ', copy everything after ', bold('Cookie:'), ' and paste it here.'),
    ],
  },
  "Signing out in that browser ends omnarr's login too.",
];

export const USER_AGENT_HELP: NoteNode[] = [
  'It says which browser the cookie comes from, and the site checks that. In the same list of headers, copy everything after ',
  bold('User-Agent:'),
  ". If you're in that browser now, omnarr can fill it in.",
];
