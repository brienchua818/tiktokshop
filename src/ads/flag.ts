/**
 * The Ads tab's one switch (Brien, 6 Dec: a GMV Max dashboard, prototype on
 * test data until the TikTok ads developer app exists).
 *
 * On, the tab shows for admins in the Studio display style only (see
 * `adsTabVisible` in access.ts). Off, nothing of it is reachable: no tab, no
 * route, no import (so its code is not even built). On, its code is a
 * separate file that is not precached (vite.config) and is downloaded only
 * when the tab is opened. Classic never shows it either way.
 */
export const ADS_ON: boolean = true
