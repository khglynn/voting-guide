/* The strip along the top of the guide when it is shown inside Kevin's own site (framed.ts): what this is, which day it's
   from, and the way to your own ballot or the results. That visit opens partway down a ballot, past the first page that would have
   said so. It takes the place of the "as it was" banner (mast.ts tryBanner). */
import { S } from '../state';
import { placeName } from './mast';
import { anyPick } from '../model/results';
import { esc, fmtDate, newEdge, BEFORE_DAY } from '../util';

const DAY = fmtDate(BEFORE_DAY, { weekday: false }), DATE = `<span class="nw">${DAY}, ${BEFORE_DAY.slice(0, 4)}</span>`;
export function stripHTML(): string {
  const go = (act: string, text: string): string => `<button class="linkbtn" data-act="${act}" data-fk="was-${act}">${text}</button>`;
  const first = (S.filled && S.index?.places[S.filled.place]?.label.replace(/\s*\(.*\)$/, '')) || '';
  const onBallot = S.view === 'ballot' && !!S.ballot;
  const says = S.tryMode === 'after' ? (onBallot && anyPick() ? `Today, with your ${DAY} picks beside the results` : 'This is today’s guide. Nothing you pick is saved.')
    : onBallot ? `<b>Kevin’s voting guide:</b> ${esc(placeName(S.ballot!))}, ${DATE}`
      : `It’s ${DATE}. Nothing you pick is saved.`;
  const acts = !onBallot ? (first ? go('see-filled', `Back to ${esc(first)}’s ballot`) : '')
    : S.tryMode === 'after' ? go('see-before', `Back to ${DAY}`) + go('change-place', 'Try your own ZIP')
      : go('change-place', 'Try your own ZIP') + go('see-landed', 'See how it landed');
  return `<div class="was-in"><p>${says}</p><p class="was-acts">${acts}</p></div>`;
}
/* The strip is as tall as its words, on a narrow phone or with larger text, and the page starts under it (styles.css --edge). */
export function fitStrip(): void {
  const h = document.querySelector<HTMLElement>('#r-was .was-in')?.offsetHeight;
  if (!h) return;
  document.documentElement.style.setProperty('--edge', `${Math.max(44, h + 1)}px`);
  newEdge();
}
