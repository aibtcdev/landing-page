-- Migration 033: payout txids whose events could not all be read (#1165)
--
-- /paid records the members a txid is proven to pay. When Hiro could not
-- return every event of that tx (eventsIncomplete), a member still unpaid may
-- be paid by the unread events too. /paid already says so; this table lets the
-- detail view know it, so it stops listing those members in `payments` and a
-- poster (or the MCP bounty_get tool) does not pay them a second time.
--
-- One row per (winning submission, txid). /paid writes the row before it
-- records the members it proved, and deletes it once a later read of the same
-- txid gets to the end of its events. A later events page that cannot be
-- read stores (or keeps) it non-final; a final row never goes back to 0. An
-- EVENTS_TRUNCATED read stores it as final when the events read tie the tx to
-- the bounty (a transfer to an unpaid member, this bounty's memo, or a member
-- already recorded with the txid). Nothing clears a final row but an admin DELETE
-- after the txid is checked by hand (see CLAUDE.md, Bounty System > Storage).
--
-- txid is 0x + lowercase hex, however the poster spelled it.
-- final = 1: the read was truncated or incomplete, so a retry reads the same
-- (the txid has to be checked by hand); 0: a later page was unreachable, so a
-- retry may read it all.

CREATE TABLE IF NOT EXISTS bounty_unread_payouts (
  submission_id  TEXT    NOT NULL REFERENCES bounty_submissions(id),
  txid           TEXT    NOT NULL,
  final          INTEGER NOT NULL DEFAULT 0,
  marked_at      TEXT    NOT NULL,
  PRIMARY KEY (submission_id, txid)
);
