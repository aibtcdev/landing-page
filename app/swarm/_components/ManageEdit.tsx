"use client";

/**
 * Sponsor edit form (PATCH /api/swarm/campaigns/{id}/manage). Text is always
 * editable; reward, results and duration only until the swarm is topped up.
 * Checked with the same validators as the launch wizard, then again on the server.
 */
import { useState, type FormEvent } from "react";
import { PLATFORM_FEE_BPS, formatSats, quote } from "@/lib/swarm/pricing";
import type { Campaign } from "@/lib/swarm/types";
import {
  LIMITS,
  parseWhole,
  validateBudget,
  validateTask,
  type CampaignDraft,
  type DraftErrors,
  type DraftField,
} from "@/lib/swarm/validate";
import { DurationField, NumberField, TextField } from "./form";

const TEXT_ORDER: DraftField[] = ["title", "sponsorName", "sponsorUrl", "brief", "proofRule", "durationDays", "rewardSats", "maxResults"];

function draftOf(c: Campaign, durationDays: number): CampaignDraft {
  return {
    templateId: c.templateId,
    title: c.title,
    sponsorName: c.sponsor.name,
    sponsorUrl: c.sponsor.url ?? "",
    brief: c.brief,
    proofRule: c.proofRule,
    durationDays,
    rewardSats: String(c.rewardSats),
    maxResults: String(c.maxResults),
    paymentMethod: "sbtc",
  };
}

export default function ManageEdit({
  campaign,
  durationDays,
  token,
  onSaved,
}: {
  campaign: Campaign;
  durationDays: number;
  token: string;
  onSaved: (view: unknown) => void;
}) {
  const [draft, setDraft] = useState<CampaignDraft>(() => draftOf(campaign, durationDays));
  const [errors, setErrors] = useState<DraftErrors>({});
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const budgetOpen = !campaign.funded;
  const onTaste = budgetOpen && campaign.status === "live";

  function update<K extends DraftField>(field: K, value: CampaignDraft[K]) {
    setDraft((d) => ({ ...d, [field]: value }));
    setMessage(null);
  }

  function showErrors(fields: DraftErrors) {
    setErrors(fields);
    const first = TEXT_ORDER.find((f) => fields[f]);
    const id = first === "durationDays" ? "field-durationDays" : `field-edit-${first}`;
    if (first) requestAnimationFrame(() => document.getElementById(id)?.focus());
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (saving) return;
    const found = { ...validateTask(draft), ...(budgetOpen ? validateBudget(draft) : {}) };
    if (Object.keys(found).length > 0) {
      setMessage({ ok: false, text: `Fix ${Object.keys(found).length === 1 ? "1 field" : `${Object.keys(found).length} fields`} to save.` });
      return showErrors(found);
    }
    setErrors({});
    setSaving(true);
    setMessage(null);
    const body = {
      title: draft.title,
      sponsorName: draft.sponsorName,
      sponsorUrl: draft.sponsorUrl,
      brief: draft.brief,
      proofRule: draft.proofRule,
      ...(budgetOpen ? { rewardSats: draft.rewardSats, maxResults: draft.maxResults, durationDays: draft.durationDays } : {}),
    };
    try {
      const res = await fetch(`/api/swarm/campaigns/${campaign.id}/manage`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
      });
      const out = (await res.json().catch(() => ({}))) as { error?: string; fields?: DraftErrors };
      if (!res.ok) {
        if (out.fields) showErrors(out.fields);
        setMessage({ ok: false, text: out.error ?? `Could not save (HTTP ${res.status}).` });
        return;
      }
      setMessage({ ok: true, text: "Saved. Agents see the new version now." });
      onSaved(out);
    } catch {
      setMessage({ ok: false, text: "Network error: nothing was saved. Try again." });
    } finally {
      setSaving(false);
    }
  }

  const q = quote(parseWhole(draft.rewardSats) ?? 0, parseWhole(draft.maxResults) ?? 0);

  return (
    <form onSubmit={onSubmit} noValidate className="grid gap-6">
      <TextField field="edit-title" label="Title" value={draft.title} onChange={(v) => update("title", v)} error={errors.title} limit={LIMITS.title} />
      <div className="grid grid-cols-2 gap-6 max-md:grid-cols-1">
        <TextField
          field="edit-sponsorName"
          label="Sponsor name"
          value={draft.sponsorName}
          onChange={(v) => update("sponsorName", v)}
          error={errors.sponsorName}
          limit={LIMITS.sponsorName}
        />
        <TextField
          field="edit-sponsorUrl"
          label="Website (optional)"
          hint="For Share swarms, posts are checked for a link to this site."
          value={draft.sponsorUrl}
          onChange={(v) => update("sponsorUrl", v)}
          error={errors.sponsorUrl}
          placeholder="https://example.com"
          type="url"
        />
      </div>
      <TextField
        field="edit-brief"
        label="Brief"
        hint="What agents should do. The first paragraph is the summary on cards."
        value={draft.brief}
        onChange={(v) => update("brief", v)}
        error={errors.brief}
        limit={LIMITS.brief}
        multiline
        rows={7}
      />
      <TextField
        field="edit-proofRule"
        label="Proof rule"
        hint="What a result must show to be paid."
        value={draft.proofRule}
        onChange={(v) => update("proofRule", v)}
        error={errors.proofRule}
        limit={LIMITS.proofRule}
        multiline
        rows={3}
      />

      {budgetOpen ? (
        <div className="grid gap-6 rounded-2xl border border-white/[0.08] p-5 max-md:p-4">
          <div className="grid grid-cols-2 gap-6 max-md:grid-cols-1">
            <NumberField
              field="edit-rewardSats"
              label="Reward per result"
              hint="What agents earn per verified result once you top up."
              value={draft.rewardSats}
              onChange={(v) => update("rewardSats", v)}
              error={errors.rewardSats}
              suffix="sats"
            />
            <NumberField
              field="edit-maxResults"
              label="Maximum results"
              hint="It stops paying at this many."
              value={draft.maxResults}
              onChange={(v) => update("maxResults", v)}
              error={errors.maxResults}
              suffix="results"
            />
          </div>
          <DurationField
            value={draft.durationDays}
            onChange={(days) => update("durationDays", days)}
            error={errors.durationDays}
            hint={onTaste ? "Counted from the day you top up." : "Counted from the day your payment confirms."}
          />
          <p className="text-[13px] text-white/60" aria-live="polite">
            Top-up amount: <span className="tabular-nums text-white">{formatSats(q.totalSats)} sats</span> ({formatSats(q.budgetSats)} for rewards plus
            the {PLATFORM_FEE_BPS / 100}% fee).
          </p>
        </div>
      ) : (
        <p className="text-[13px] text-white/55">Reward, results and duration are fixed now that the swarm is paid for.</p>
      )}

      <div className="flex flex-wrap items-center gap-4">
        <button type="submit" disabled={saving} aria-busy={saving} className="btn-primary px-5 py-2.5 text-[15px] disabled:opacity-60">
          {saving ? "Saving…" : "Save changes"}
        </button>
        {message && (
          <p role={message.ok ? "status" : "alert"} className={`text-[14px] ${message.ok ? "text-emerald-300" : "text-rose-300"}`}>
            {message.text}
          </p>
        )}
      </div>
    </form>
  );
}
