/**
 * The word pad's one switch (Brien, 5 Dec: "Remove the word pad feature
 * across the whole app first").
 *
 * Off for now, not deleted: set this back to `true` and every part of it
 * returns as it was. While it is off, in Studio:
 *
 *   - the single listing's variant name and Bulk Add's shared name are plain
 *     text boxes (keyboard only), with the same 50-character preview and
 *     checks; no Word pad / Keys toggle, no next-word, "Same as" or Shorten
 *     chips, no long-press menu, no Customise screen;
 *   - Bulk Add has no word strip: each photo keeps its own suffix box, Qty
 *     stepper and a small remove (with Undo);
 *   - the single listing keeps the pad field's two warnings (the full name
 *     past TikTok's 50, and a name an earlier variation already has);
 *   - the pad's code (WordPad, BulkStrip, Customise) is never imported, and
 *     the service worker does not precache its chunks (vite.config.ts);
 *   - nothing writes to the team's word list (no queued edits are sent, no
 *     words are learned). Voice and AI name still tidy their answer with the
 *     team's words: Studio's listing screen reads the list once a session,
 *     silently (refreshWordList in store.ts).
 *
 * Classic never had the word pad and is unchanged.
 */
export const WORDPAD_ON: boolean = false
