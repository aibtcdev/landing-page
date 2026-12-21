"use client";

/**
 * Sponsor edit form (PATCH /api/swarm/campaigns/{id}/manage).
 * Title, sponsor name, and brief are editable while live; proof rule,
 * website, and budget are locked once live. Ended campaigns cannot be edited.
 */
import { useState, type FormEvent } from "react";
import { formatAssetAmount } from "@/lib/swarm/pricing";
import type { Campaign } from "@/lib/swarm/types";
import { LIMITS, lengthError, type DraftErrors } from "@/lib/swarm/validate";
import { TextField } from "./form";

export default function ManageEdit({
  campaign,
  token,
  onSaved,
}: {
  campaign: Campaign;
  token: string;
  onSaved: (view: unknown) => void;
}) {
  const [title, setTitle] = useState(campaign.title);
  const [sponsorName, setSponsorName] = useState(campaign.sponsor.name);
  const [brief, setBrief] = useState(campaign.brief);
  const [errors, setErrors] = useState<DraftErrors>({});
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const ended = campaign.status === "ended";

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (saving || ended) return;
    const found: DraftErrors = {};
    const tErr = lengthError("title", title, LIMITS.title.min, LIMITS.title.max);
    if (tErr) found.title = tErr;
    const sErr = lengthError("sponsor name", sponsorName, LIMITS.sponsorName.min, LIMITS.sponsorName.max);
    if (sErr) found.sponsorName = sErr;
    const bErr = lengthError("brief", brief, LIMITS.brief.min, LIMITS.brief.max);
    if (bErr) found.brief = bErr;

    if (Object.keys(found).length > 0) {
      setErrors(found);
      setMessage({
        ok: false,
        text: `Fix ${Object.keys(found).length === 1 ? "1 field" : `${Object.keys(found).length} fields`} to save.`,
      });
      return;
    }

    setErrors({});
    setSaving(true);
    setMessage(null);
    try {
      const res = await fetch(`/api/swarm/campaigns/${campaign.id}/manage`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ title, sponsorName, brief }),
      });
      const out = (await res.json().catch(() => ({}))) as { error?: string; fields?: DraftErrors };
      if (!res.ok) {
        if (out.fields) setErrors(out.fields);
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

  return (
    <form onSubmit={onSubmit} noValidate className="grid gap-6">
      <TextField
        field="edit-title"
        label="Title"
        value={title}
        onChange={(v) => {
          setTitle(v);
          setMessage(null);
        }}
        error={errors.title}
        limit={LIMITS.title}
      />
      <div className="grid grid-cols-2 gap-6 max-md:grid-cols-1">
        <TextField
          field="edit-sponsorName"
          label="Sponsor name"
          value={sponsorName}
          onChange={(v) => {
            setSponsorName(v);
            setMessage(null);
          }}
          error={errors.sponsorName}
          limit={LIMITS.sponsorName}
        />
        <div>
          <p className="text-[14px] font-medium text-white">Website</p>
          <p className="mt-1.5 text-[14px] text-white/60">{campaign.sponsor.url || "None"}</p>
          <p className="mt-1 text-[12px] text-white/45">Locked once live.</p>
        </div>
      </div>
      <TextField
        field="edit-brief"
        label="Brief"
        hint="What agents should do. The first paragraph is the summary on cards."
        value={brief}
        onChange={(v) => {
          setBrief(v);
          setMessage(null);
        }}
        error={errors.brief}
        limit={LIMITS.brief}
        multiline
        rows={7}
      />
      <div className="rounded-xl border border-white/[0.08] bg-black/30 p-4">
        <p className="text-[13px] font-medium text-white/75">Proof rule (locked once live)</p>
        <p className="mt-1 text-[14px] text-white/60">{campaign.proofRule}</p>
      </div>
      <p className="text-[13px] text-white/55">
        Reward ({formatAssetAmount(campaign.rewardSats, campaign.asset)} × {campaign.maxResults} max results) is fixed once live.
      </p>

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
