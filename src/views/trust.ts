/* The foot of every page, two quiet lines, the same wherever you are (Kevin, Oct 21: "less loud", one
   design). Line one: how many cities and whose friends, the count opening the list of places. Line two:
   How this guide works, Bug or idea?, Request a city, Support ("Say thanks" in the iPhone app). Each opens the shelf,
   one sheet from the bottom of the screen (views/shelf.ts; Kevin, Oct 21: "let's use that for all of
   them"), except Bug or idea?, which is his board for every site (Dec 27, common.boardUrl). The iPhone app keeps
   Report a problem and its form there: what the app says it collects is on the App Store, and the board isn't in it. On the ballot and My plan the foot is its own region (#r-trust); on the share page it sits
   above the crowd (pass.ts); on the first page it is the small print under the pad (mast.ts). */
import type { Index } from '../types';
import { S } from '../state';
import { boardUrl, kevinLink, shelfAttrs } from './common';
import { inApp } from '../native';

/* How many cities the guide covers: each place counts once, except that DC's wards are one city
   and New York City's boroughs are one. */
export function cityCount(idx: Pick<Index, 'places'>): number {
  // A city split by county (Austin, Austin (Williamson County)) is one city: the pages share a state and a
  // label once the "(… County)" bracket is dropped.
  // A later election's ballot is a city it already has. A city still being checked, open on this device from its request's preview, isn't counted yet.
  const bare = (label: string): string => label.replace(/\s*\(.*\)$/, '');
  const live = Object.entries(idx.places).filter(([, p]) => !p.preview && !p.election);
  const split = new Set(live.map(([, p]) => p).filter((p) => /\(.+ County\)$/.test(p.label)).map((p) => `${p.state}|${bare(p.label)}`));
  return new Set(live.map(([id, p]) => (p.state === 'DC' ? 'DC' : /^nyc-/.test(id) ? 'NYC' : split.has(`${p.state}|${bare(p.label)}`) ? `${p.state}|${bare(p.label)}` : id))).size;
}

export function trustHTML(inDoor = false): string {
  const idx = S.index;
  const n = idx ? cityCount(idx) : 0;
  // A link on every page (Kevin, Oct 21: "33 cities lost its link"); from a ballot, a place picked there
  // starts over at the first page, as Change does, and the ballot you left stays saved.
  const cover = idx ? `Covers <button class="linkbtn" ${shelfAttrs({ kind: 'cities', fk: 'browse' })}>${n} ${n === 1 ? 'city' : 'cities'}</button> where ${kevinLink()}’s friends live.` : '';
  const links = [
    `<button class="linkbtn" ${shelfAttrs({ kind: 'how', fk: 'help-how' })}>How this guide works</button>`,
    inApp ? `<button class="linkbtn" ${shelfAttrs({ kind: 'report', fk: 'help-report' })}>Report a problem</button>`
      : `<a class="linkbtn" href="${boardUrl()}" target="_blank" rel="noopener" data-fk="help-board">Bug or idea?</a>`,
    `<button class="linkbtn" ${shelfAttrs({ kind: 'city', fk: 'help-city' })}>Request a city</button>`,
    `<button class="linkbtn" ${shelfAttrs({ kind: 'support', fk: 'help-support' })}>${inApp ? 'Say thanks' : 'Support'}</button>`,
  ].map((l, i, all) => (i < all.length - 1 ? `<span>${l} ·</span>` : l)).join(' '); // each dot stays with the link before it, so no line starts with one
  return `<footer class="trust${inDoor ? '' : ' wrap'}">${cover ? `<p class="fine foot-line">${cover}</p>` : ''}
    <p class="fine foot-line foot-acts">${links}</p>
  </footer>`;
}
