"use client";

/**
 * Sponsor edit form (PATCH /api/swarm/campaigns/{id}/manage).
 * Title, sponsor name, and brief are editable while live/awaiting-payment;
 * proof rule, website, currency, reward, results, and duration lock once funded.
 * Ended campaigns cannot be edited.
 */
import { useState, type FormEvent } from "react";
import { ASSET_META, PAYMENT_METHODS, isSwarmAsset } from "@/lib/swarm/catalog";
import { formatAssetAmount, quote, unitsToInputString } from "@/lib/swarm/pricing";
import type { Campaign, SwarmAsset } from "@/lib/swarm/types";
import {
  LIMITS,
  parseAssetReward,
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
    rewardSats: unitsToInputString(c.rewardSats, c.asset),
    maxResults: String(c.maxResults),
    paymentMethod: c.asset,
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
  const ended = campaign.status === "ended";
  const budgetOpen = !campaign.funded && !ended;
  const onTaste = budgetOpen && campaign.status === "live";
  const asset: SwarmAsset = isSwarmAsset(draft.paymentMethod) ? draft.paymentMethod : "sbtc";
  const assetMeta = ASSET_META[asset];

  function update<K extends DraftField>(field: K, value: CampaignDraft[K]) {
    setDraft((d) => ({ ...d, [field]: value }));
    setMessage(null);
  }

  function changeAsset(next: SwarmAsset) {
    if (next === asset) return;
    setDraft((d) => ({
      ...d,
      paymentMethod: next,
      rewardSats: unitsToInputString(ASSET_META[next].defaultRewards[campaign.templateId], next),
    }));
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
    if (saving || ended) return;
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
      brief: draft.brief,
      ...(budgetOpen
        ? {
            sponsorUrl: draft.sponsorUrl,
            proofRule: draft.proofRule,
            rewardSats: draft.rewardSats,
            maxResults: draft.maxResults,
            durationDays: draft.durationDays,
            paymentMethod: asset,
          }
        : {}),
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

  if (ended) {
    return <p className="text-[14px] text-white/60">This campaign has ended, so its settings are locked.</p>;
  }

  const rewardUnits = parseAssetReward(draft.rewardSats, asset) ?? 0;
  const q = quote(rewardUnits, parseWhole(draft.maxResults) ?? 0);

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
        {budgetOpen ? (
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
        ) : (
          <div>
            <p className="text-[14px] font-medium text-white">Website</p>
            <p className="mt-1.5 text-[14px] text-white/60">{campaign.sponsor.url || "None"}</p>
            <p className="mt-1 text-[12px] text-white/45">Locked once funded.</p>
          </div>
        )}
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
      {budgetOpen ? (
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
      ) : (
        <div className="rounded-xl border border-white/[0.08] bg-black/30 p-4">
          <p className="text-[13px] font-medium text-white/75">Proof rule (locked after funding)</p>
          <p className="mt-1 text-[14px] text-white/60">{campaign.proofRule}</p>
        </div>
      )}

      {budgetOpen ? (
        <div className="grid gap-6 rounded-2xl border border-white/[0.08] p-5 max-md:p-4">
          <fieldset>
            <legend className="mb-2 text-[14px] font-medium text-white">Payment asset</legend>
            <div className="flex flex-wrap gap-2">
              {PAYMENT_METHODS.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  aria-pressed={asset === m.id}
                  onClick={() => changeAsset(m.id)}
                  className={`rounded-xl border px-3.5 py-2 text-[13px] font-medium transition-colors ${
                    asset === m.id ? "border-[#F7931A]/70 bg-[#F7931A]/[0.1] text-white" : "border-white/[0.12] text-white/65 hover:border-white/25"
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>
          </fieldset>
          <div className="grid grid-cols-2 gap-6 max-md:grid-cols-1">
            <NumberField
              field="edit-rewardSats"
              label="Reward per result"
              hint={`What agents earn in ${assetMeta.symbol} per verified result once you top up.`}
              value={draft.rewardSats}
              onChange={(v) => update("rewardSats", v)}
              error={errors.rewardSats}
              suffix={assetMeta.inputUnit}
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
            Top-up amount: <span className="tabular-nums text-white">{formatAssetAmount(q.totalSats, asset)}</span>.
          </p>
        </div>
      ) : (
        <p className="text-[13px] text-white/55">Currency, reward, results, duration, proof rule, and website are fixed now that the swarm is funded.</p>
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
