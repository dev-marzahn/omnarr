// The fake definitions server's package: definitions written for
// omnarr's e2e in the Cardigann format. None is copied from Prowlarr's or
// Jackett's files, so the package's licence stays clean.

const torrentTable = (category: string) => `  rows:
    selector: "table#torrents > tbody > tr"
  fields:
    category:
      text: ${category}
    title:
      selector: td.name a
      filters:
        - name: trim
    details:
      selector: td.name a
      attribute: href
    download:
      selector: td.name a
      attribute: href
    size:
      selector: td.size
    seeders:
      selector: td.seeders
    leechers:
      selector: td.leechers
    date:
      selector: td.added
      filters:
        - name: append
          args: " +00:00"
        - name: dateparse
          args: "yyyy-MM-dd HH:mm:ss zzz"

download:
  selectors:
    - selector: a.download
      attribute: href
`;

export const STAR_SITE = (origin: string) => `---
id: starsite
name: Star Site
description: "The e2e's made-up public anime tracker"
language: en-US
type: public
encoding: UTF-8
links:
  - ${origin}/star/

caps:
  categorymappings:
    - {id: anime, cat: TV/Anime, desc: "Anime"}
  modes:
    search: [q]
    tv-search: [q, season, ep]

settings:
  - name: sort
    type: select
    label: Sort by
    default: added
    options:
      added: Date added
      seeders: Seeders
  - name: about
    type: info
    label: About
    default: "A fake site for the e2e."

search:
  paths:
    - path: "{{ if .Keywords }}search{{ else }}latest{{ end }}"
  inputs:
    q: "{{ .Keywords }}"
    sort: "{{ .Config.sort }}"
${torrentTable('anime')}`;

const PRIVY = (origin: string) => `---
id: privy
name: Privy
description: "A made-up private tracker"
language: en-US
type: private
encoding: UTF-8
links:
  - ${origin}/privy/

caps:
  categorymappings:
    - {id: tv, cat: TV, desc: "TV"}
  modes:
    search: [q]
    tv-search: [q, season, ep]

settings:
  - name: username
    type: text
    label: Username
  - name: password
    type: password
    label: Password

login:
  path: login
  method: form
  form: form#login
  inputs:
    username: "{{ .Config.username }}"
    password: "{{ .Config.password }}"
  error:
    - selector: div.error
  test:
    path: browse
    selector: a.logout

search:
  paths:
    - path: browse
  inputs:
    q: "{{ .Keywords }}"
${torrentTable('tv')}`;

const NYAA_LIKE = `---
id: nyaasi
name: Nyaa.si
description: "Listed so the catalogue shows it as built in"
language: en-US
type: public
encoding: UTF-8
links:
  - https://nyaa.invalid/
caps:
  modes:
    search: [q]
settings: []
search:
  paths:
    - path: "/"
  rows:
    selector: tr
  fields:
    title:
      selector: a
`;

export const packageFiles = (origin: string): Record<string, string> => ({
  'starsite.yml': STAR_SITE(origin),
  'privy.yml': PRIVY(origin),
  'nyaasi.yml': NYAA_LIKE,
});
