import { describe, expect, test } from 'vite-plus/test';

import { cookieHelp, hasText, parseNote } from '../lib/siteNotes';

const SITE = 'https://lantern.test/';

describe('a note from a definition file', () => {
  test('keeps bold, italic, lists, breaks and web links', () => {
    expect(parseNote(`Open <b>My <i>Settings</i></b><br><ol><li>One</li></ol><a href="${SITE}">Lantern</a> &amp; more`)).toEqual([
      'Open ',
      { tag: 'b', children: ['My ', { tag: 'i', children: ['Settings'] }] },
      { tag: 'br', children: [] },
      { tag: 'ol', children: [{ tag: 'li', children: ['One'] }] },
      { tag: 'a', href: SITE, children: ['Lantern'] },
      ' & more',
    ]);
  });

  test.each([
    ['a script and a style drop with their content', 'a<script>alert(1)</script><style>b{}</style>', ['a']],
    ['an image drops', '<img src=x onerror=alert(1)>a', ['a']],
    ['an event handler drops', '<b onclick="alert(1)">a</b>', [{ tag: 'b', children: ['a'] }]],
    ["a link's other attributes drop", `<a href="${SITE}" onclick="alert(1)" target="_top">a</a>`, [{ tag: 'a', href: SITE, children: ['a'] }]],
    ['a javascript: link is plain text', '<a href="javascript:alert(1)">a</a>', ['a']],
    ['an encoded javascript: link is plain text', '<a href=" &#106;ava&#09;script:alert(1)">a</a>', ['a']],
    ['a data: link is plain text', '<a href="data:text/html,<script>alert(1)</script>">a</a>', ['a']],
    ['another tag drops and its text stays', '<iframe src="https://lantern.test/"></iframe><div><svg onload=alert(1)>a</svg></div>', ['a']],
    ['escaped markup stays text', '&lt;script&gt;', ['<script>']],
  ])('%s', (_, html, nodes) => {
    expect(parseNote(html)).toEqual(nodes);
  });

  test('a note of 900 KB of nested tags neither crashes nor hangs, and keeps the text 20,000 tags deep', () => {
    const note = parseNote(`${'<b>'.repeat(20_000)}deep${'<b>'.repeat(280_000)}`);
    expect(hasText(note)).toBe(true);
    expect(JSON.stringify(note)).toContain('deep');
  });
});

test("the cookie help links to the chosen address, unless it isn't a web address", () => {
  const links = (siteLink: string) => JSON.stringify(cookieHelp(siteLink)).match(/"href":"[^"]*"/g);
  expect(links('https://mirror.lantern.test/login')).toEqual(['"href":"https://mirror.lantern.test/login"']);
  expect(links('javascript:alert(1)')).toBeNull();
});
