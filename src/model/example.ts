/* The example ballot, vote.kevinhg.com/?try=example (Dec 28, 2026): one filled-in ballot to look at, for someone who arrives
   with no ZIP to type. The first page links to it (views/mast.ts), and another site can. Never call it a "sample ballot"
   on the page: that is what an election office sends voters, and the guide links to those.

   Whose picks: nobody's. The guide is nonpartisan and never recommends, and a ballot with names ticked can read as
   Kevin's, so the picks come only from two fills the guide already offers everyone: where the default sources (newspapers
   and nonpartisan guides) agree, and the judges their official review favors. The page says so (views/mast.ts
   tryBanner). Where those say nothing the race stays open. Never add a pick by hand.

   Why Denver: those two rules decide over half of its ballot, in every part of it but Congress and the council, for
   candidates of both parties, and two of the picks lost. Austin's papers agree on more names, but all thirteen are one party's.
   Chicago's own ballot is live until Feb 23, 2027.

   What it never does: save, count as a visit, or take an address or a message to send (`isExample`, address.ts
   `onExample`). It holds this one ballot; any other asked for on it opens in the guide itself (app.ts leaveExample). */
import { S } from '../state';
import { planAgree, planJudges, applyFills, forgetUndo } from './bulk';

/* The questions an address answers, answered as the guide's own lookup does for Denver's City and County Building, a public
   office (1437 Bannock St). The lookup doesn't know transit districts: C is the one its race describes as central Denver. */
export const EXAMPLE = {
  st: 'CO',
  place: 'denver-co',
  name: 'Denver', // before the data is here
  districts: {
    'federal|U.S. House of Representatives': 'co-us-house-1',
    'state|State Senate': 'co-sd-31',
    'state|State House of Representatives': 'co-hd-5',
    'special_district|RTD Board of Directors': 'co-rtd-c',
  } as Record<string, string>,
  mine: ['co-sboe-1'],
  notMine: ['co-cu-regent-6'],
};
export function fillExample(): void {
  S.b.districts = { ...EXAMPLE.districts };
  S.b.mine = [...EXAMPLE.mine];
  S.b.notMine = [...EXAMPLE.notMine];
  applyFills(planAgree().fills);
  applyFills(planJudges().fills);
  forgetUndo();
}
