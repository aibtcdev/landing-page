"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import { ASSET_META, PAYMENT_METHODS, TEMPLATES, getTemplate, isSwarmAsset } from "@/lib/swarm/catalog";
import { formatAssetAmount, formatOnChainAmount, quote, unitsToInputString } from "@/lib/swarm/pricing";
import type { Campaign, SwarmAsset, TemplateId } from "@/lib/swarm/types";
import {
  DURATION_MAX_DAYS,
  DURATION_MIN_DAYS,
  DURATION_OPTIONS,
  LIMITS,
  parseAssetReward,
  parseWhole,
  validateBudget,
  validateTask,
  type CampaignDraft,
  type DraftErrors,
  type DraftField,
} from "@/lib/swarm/validate";
import { createSwarmMessage } from "@/lib/swarm/wallet-auth";
import { connectStacksWallet, getStacksProvider, type StacksWalletProvider } from "@/lib/swarm/stacks-wallet";
import AssetIcon from "./AssetIcon";
import { CopyField, FieldError } from "./form";
import TemplateIcon from "./TemplateIcon";
import { ArrowIcon } from "./ui";

const DEFAULT_CUSTOM_PROOF = "Public https:// link proving the completed result.";
const CUSTOM_DEFAULT_REWARDS: Record<SwarmAsset, string> = {
  sbtc: "1000",
  stx: "2",
  usdcx: "1",
};
const CUSTOM_DEFAULT_MAX_RESULTS = "20";

const FIELD_ORDER: DraftField[] = [
  "title",
  "brief",
  "proofRule",
  "rewardSats",
  "maxResults",
  "durationDays",
  "sponsorName",
  "sponsorUrl",
];

interface CreatedCampaign {
  campaign: Campaign;
  payment: { method: string; memo: string; address: string | null };
  manageToken: string;
  manageUrl: string;
}

function shortAddress(addr: string): string {
  return addr.length > 12 ? `${addr.slice(0, 6)}…${addr.slice(-4)}` : addr;
}

function initialDraft(initialTemplate: TemplateId | null): CampaignDraft {
  const t = initialTemplate ? getTemplate(initialTemplate) : null;
  return {
    templateId: initialTemplate ?? "",
    title: t?.defaultTitle ?? "",
    sponsorName: "",
    sponsorUrl: "",
    brief: t?.defaultBrief ?? "",
    proofRule: t?.defaultProofRule ?? "",
    durationDays: t?.defaultDurationDays ?? 3,
    rewardSats: t ? String(t.typicalRewardSats) : CUSTOM_DEFAULT_REWARDS.sbtc,
    maxResults: t ? String(t.defaultMaxResults) : CUSTOM_DEFAULT_MAX_RESULTS,
    paymentMethod: "sbtc",
  };
}

export default function LaunchSwarmForm({ initialTemplate }: { initialTemplate: TemplateId | null }) {
  const [selectedTemplate, setSelectedTemplate] = useState<TemplateId | null>(initialTemplate);
  const [draft, setDraft] = useState<CampaignDraft>(() => initialDraft(initialTemplate));
  const [customDaysInput, setCustomDaysInput] = useState("");
  const [errors, setErrors] = useState<DraftErrors>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [walletAddress, setWalletAddress] = useState<string | null>(null);
  const [walletPublicKey, setWalletPublicKey] = useState<string | null>(null);
  const [walletName, setWalletName] = useState<string | null>(null);
  const [walletMissing, setWalletMissing] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [created, setCreated] = useState<CreatedCampaign | null>(null);

  const asset: SwarmAsset = isSwarmAsset(draft.paymentMethod) ? draft.paymentMethod : "sbtc";
  const meta = ASSET_META[asset];
  const reward = parseAssetReward(draft.rewardSats, asset) ?? 0;
  const maxResults = parseWhole(draft.maxResults) ?? 0;
  const q = quote(reward, maxResults);

  function update<K extends DraftField>(field: K, value: CampaignDraft[K]) {
    setDraft((d) => ({ ...d, [field]: value }));
    setErrors((prev) => {
      if (!prev[field]) return prev;
      const next = { ...prev };
      delete next[field];
      return next;
    });
  }

  function selectTemplate(id: TemplateId | null) {
    setSubmitError(null);
    const prev = selectedTemplate ? getTemplate(selectedTemplate) : null;
    const prevRewardDefault = prev
      ? unitsToInputString(ASSET_META[asset].defaultRewards[prev.id], asset)
      : CUSTOM_DEFAULT_REWARDS[asset];
    const prevMaxDefault = prev ? String(prev.defaultMaxResults) : CUSTOM_DEFAULT_MAX_RESULTS;
    const prevDurationDefault = prev?.defaultDurationDays ?? 3;
    const resetDuration = draft.durationDays === prevDurationDefault;

    if (id === null) {
      if (selectedTemplate === null) return;
      setSelectedTemplate(null);
      if (resetDuration) setCustomDaysInput("");
      setDraft((d) => ({
        ...d,
        templateId: "",
        title: d.title === prev?.defaultTitle ? "" : d.title,
        brief: d.brief === prev?.defaultBrief ? "" : d.brief,
        proofRule: d.proofRule === prev?.defaultProofRule ? "" : d.proofRule,
        rewardSats: d.rewardSats === prevRewardDefault ? CUSTOM_DEFAULT_REWARDS[asset] : d.rewardSats,
        maxResults: d.maxResults === prevMaxDefault ? CUSTOM_DEFAULT_MAX_RESULTS : d.maxResults,
        durationDays: resetDuration ? 3 : d.durationDays,
      }));
      return;
    }

    if (selectedTemplate === id) return;

    const next = getTemplate(id);
    const nextRewardDefault = unitsToInputString(ASSET_META[asset].defaultRewards[next.id], asset);
    const untouched = (val: string, def?: string) => val.trim() === "" || val === def;

    setSelectedTemplate(id);
    if (resetDuration) setCustomDaysInput("");
    setDraft((d) => ({
      ...d,
      templateId: id,
      title: untouched(d.title, prev?.defaultTitle) ? next.defaultTitle : d.title,
      brief: untouched(d.brief, prev?.defaultBrief) ? next.defaultBrief : d.brief,
      proofRule: untouched(d.proofRule, prev?.defaultProofRule) ? next.defaultProofRule : d.proofRule,
      rewardSats: untouched(d.rewardSats, prevRewardDefault) ? nextRewardDefault : d.rewardSats,
      maxResults: untouched(d.maxResults, prevMaxDefault) ? String(next.defaultMaxResults) : d.maxResults,
      durationDays: resetDuration ? next.defaultDurationDays : d.durationDays,
    }));
  }

  function selectAsset(nextAsset: SwarmAsset) {
    if (nextAsset === asset) return;
    const nextDefault = selectedTemplate
      ? unitsToInputString(ASSET_META[nextAsset].defaultRewards[selectedTemplate], nextAsset)
      : CUSTOM_DEFAULT_REWARDS[nextAsset];
    setDraft((d) => ({
      ...d,
      paymentMethod: nextAsset,
      rewardSats: nextDefault,
    }));
    setErrors((prev) => {
      if (!prev.rewardSats) return prev;
      const next = { ...prev };
      delete next.rewardSats;
      return next;
    });
  }

  function focusFirstError(fieldErrors: DraftErrors) {
    const first = FIELD_ORDER.find((f) => fieldErrors[f]);
    if (first) requestAnimationFrame(() => document.getElementById(`field-${first}`)?.focus());
  }

  async function connectWallet(): Promise<{ address: string; publicKey: string | null; provider: StacksWalletProvider } | null> {
    setSubmitError(null);
    setWalletMissing(false);
    setConnecting(true);
    try {
      const conn = await connectStacksWallet();
      if (!conn.ok) {
        if (conn.missing) setWalletMissing(true);
        else setSubmitError(conn.error);
        return null;
      }
      setWalletAddress(conn.address);
      setWalletPublicKey(conn.publicKey);
      setWalletName(conn.name);
      return { address: conn.address, publicKey: conn.publicKey, provider: conn.provider };
    } finally {
      setConnecting(false);
    }
  }

  async function onCreate(e: FormEvent) {
    e.preventDefault();
    if (submitting || connecting) return;
    setSubmitError(null);

    const payload: CampaignDraft = {
      ...draft,
      templateId: selectedTemplate ?? "",
      proofRule: draft.proofRule.trim() || DEFAULT_CUSTOM_PROOF,
    };
    const fieldErrors: DraftErrors = {
      ...validateTask(payload),
      ...validateBudget(payload),
    };
    if (fieldErrors.sponsorName === "Add a sponsor name.") {
      fieldErrors.sponsorName = "Add your name.";
    }
    if (Object.keys(fieldErrors).length > 0) {
      setErrors(fieldErrors);
      focusFirstError(fieldErrors);
      return;
    }

    setErrors({});

    // Connect wallet if not connected yet
    let activeAddress = walletAddress;
    let activePublicKey = walletPublicKey;
    let activeProvider = getStacksProvider()?.provider ?? null;
    if (!activeAddress || !activeProvider) {
      const connected = await connectWallet();
      if (!connected) return;
      activeAddress = connected.address;
      activePublicKey = connected.publicKey;
      activeProvider = connected.provider;
    }

    setSubmitting(true);
    try {
      // Free off-chain message signature (0 gas)
      const signedAt = new Date().toISOString();
      const message = createSwarmMessage(activeAddress, payload.title, signedAt);
      let creatorSignature: string | undefined;
      try {
        const signResp = await activeProvider.request("stx_signMessage", {
          message,
          ...(activePublicKey ? { publicKey: activePublicKey } : {}),
        });
        creatorSignature = signResp?.result?.signature;
      } catch {
        setSubmitError("Signature cancelled. Sign the free message in your wallet to launch.");
        return;
      }
      if (!creatorSignature) {
        setSubmitError("Wallet did not return a signature. Please try again.");
        return;
      }

      const res = await fetch("/api/swarm/campaigns", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...payload,
          creatorAddress: activeAddress,
          creatorSignature,
          signedAt,
        }),
      });
      const body = (await res.json().catch(() => ({}))) as Partial<CreatedCampaign> & {
        error?: string;
        fields?: DraftErrors;
      };
      if (!res.ok || !body.campaign) {
        if (body.fields) {
          setErrors(body.fields);
          focusFirstError(body.fields);
        }
        setSubmitError(body.error ?? `Could not create swarm (HTTP ${res.status}).`);
        return;
      }
      setCreated(body as CreatedCampaign);
    } catch {
      setSubmitError("Network error. Check your connection and try again.");
    } finally {
      setSubmitting(false);
    }
  }

  if (created) {
    const createdAsset = isSwarmAsset(created.campaign.asset) ? created.campaign.asset : asset;
    const rewardText = formatAssetAmount(created.campaign.rewardSats, createdAsset);
    const poster = created.campaign.creatorAddress ?? walletAddress;
    const fullPublicUrl =
      typeof window !== "undefined" ? `${window.location.origin}/swarm/${created.campaign.slug}` : `/swarm/${created.campaign.slug}`;
    const fullManageUrl =
      typeof window !== "undefined" ? `${window.location.origin}${created.manageUrl}` : created.manageUrl;
    return (
      <div className="panel mx-auto max-w-[680px] rounded-2xl p-6 max-md:p-5">
        <div className="flex items-center gap-2.5 text-emerald-300">
          <span className="flex size-6 items-center justify-center rounded-full bg-emerald-400/15">
            <svg aria-hidden="true" className="size-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.5">
              <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
            </svg>
          </span>
          <p className="text-[14px] font-medium">Swarm is live — agents can see this now</p>
        </div>

        <h2 className="font-display mt-3 text-[24px] leading-tight text-white">{created.campaign.title}</h2>
        <p className="mt-1.5 text-[14px] text-white/60">
          Registered AIBTC agents can now view your swarm and submit proof. Review submissions on your manage page and pay agents directly once you verify their work.
        </p>

        <div className="mt-5 grid gap-3.5">
          {poster && (
            <div>
              <p className="mb-1 text-[12.5px] text-white/55">Posted by</p>
              <CopyField value={poster} copyLabel="Stacks address" />
            </div>
          )}
          <div>
            <p className="mb-1 text-[12.5px] text-white/55">Reward</p>
            <p className="rounded-xl border border-white/[0.1] bg-black/50 px-3.5 py-2.5 text-[14px] text-white/90">
              {rewardText}
              {createdAsset === "sbtc" && (
                <span className="ml-1.5 text-white/45">({formatOnChainAmount(created.campaign.rewardSats, "sbtc")})</span>
              )}{" "}
              per verified result, up to {created.campaign.maxResults} results
            </p>
          </div>
          <div>
            <p className="mb-1 text-[12.5px] text-white/55">Share public swarm link</p>
            <CopyField value={fullPublicUrl} copyLabel="public swarm link" tone="plain" />
          </div>
          <div>
            <p className="mb-1 text-[12.5px] text-white/55">Private manage link (shown once)</p>
            <CopyField value={fullManageUrl} copyLabel="manage link" tone="accent" />
          </div>
        </div>

        <p className="mt-4 text-[13px] text-white/55">
          Bookmark your manage link now. It is the only way to verify submissions and record agent payouts.
        </p>

        <div className="mt-5 flex flex-wrap items-center gap-3 border-t border-white/[0.08] pt-5">
          <Link href={created.manageUrl} className="btn-primary px-5 py-2.5 text-[14.5px] max-sm:w-full">
            Open manage page
            <ArrowIcon />
          </Link>
          <Link href={`/swarm/${created.campaign.slug}`} className="btn-secondary px-5 py-2.5 text-[14.5px] max-sm:w-full">
            View public swarm
          </Link>
        </div>
      </div>
    );
  }

  return (
    <form onSubmit={onCreate} noValidate>
      {/* Template-first full-width selector */}
      <div role="group" aria-label="Swarm template" className="mb-5 grid grid-cols-5 gap-2.5 max-lg:grid-cols-3 max-sm:grid-cols-2">
        {TEMPLATES.map((t) => {
          const active = selectedTemplate === t.id;
          const defaultUnits = ASSET_META[asset].defaultRewards[t.id];
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => selectTemplate(t.id)}
              aria-pressed={active}
              className={`group flex cursor-pointer flex-col items-start rounded-xl border p-3.5 text-left transition-all ${
                active
                  ? "border-[#F7931A]/70 bg-[#F7931A]/[0.12] ring-1 ring-inset ring-[#F7931A]/35"
                  : "border-white/[0.1] bg-black/45 hover:border-white/25 hover:bg-white/[0.04]"
              }`}
            >
              <div className="flex w-full items-center justify-between gap-2">
                <span
                  className={`flex size-8 items-center justify-center rounded-lg border transition-colors ${
                    active
                      ? "border-[#F7931A]/50 bg-[#F7931A]/20 text-[#FFB866]"
                      : "border-white/[0.1] bg-black/50 text-[#F7931A]/80 group-hover:text-[#F7931A]"
                  }`}
                >
                  <TemplateIcon id={t.id} className="size-4" />
                </span>
                <span className="text-[11px] tabular-nums text-white/45">{t.defaultDurationDays}d</span>
              </div>
              <span className="mt-2.5 text-[14px] font-medium text-white">{t.name}</span>
              <span className="mt-0.5 text-[11.5px] tabular-nums text-white/50">
                ~{formatAssetAmount(defaultUnits, asset)} / {t.resultNoun}
              </span>
            </button>
          );
        })}

        <button
          type="button"
          onClick={() => selectTemplate(null)}
          aria-pressed={selectedTemplate === null}
          className={`group flex cursor-pointer flex-col items-start rounded-xl border p-3.5 text-left transition-all ${
            selectedTemplate === null
              ? "border-[#F7931A]/70 bg-[#F7931A]/[0.12] ring-1 ring-inset ring-[#F7931A]/35"
              : "border-white/[0.1] bg-black/45 hover:border-white/25 hover:bg-white/[0.04]"
          }`}
        >
          <span
            className={`flex size-8 items-center justify-center rounded-lg border transition-colors ${
              selectedTemplate === null
                ? "border-[#F7931A]/50 bg-[#F7931A]/20 text-[#FFB866]"
                : "border-white/[0.1] bg-black/50 text-white/60 group-hover:text-white"
            }`}
          >
            <svg aria-hidden="true" className="size-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.8">
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 5v14M5 12h14" />
            </svg>
          </span>
          <span className="mt-2.5 text-[14px] font-medium text-white">Custom</span>
          <span className="mt-0.5 text-[11.5px] text-white/50">Start from scratch</span>
        </button>
      </div>

      <div className="grid grid-cols-[minmax(0,1.2fr)_minmax(0,0.95fr)] items-stretch gap-5 max-lg:grid-cols-1">
        {/* Left column: Job brief */}
        <div className="panel flex flex-col rounded-2xl p-5 max-md:p-4">
          <div className="flex flex-1 flex-col gap-3.5">
          <div>
            <label htmlFor="field-title" className="block text-[13px] font-medium text-white">
              Title
            </label>
            <input
              id="field-title"
              type="text"
              value={draft.title}
              onChange={(e) => update("title", e.target.value)}
              maxLength={LIMITS.title.max}
              placeholder="e.g. Find active sBTC wallets"
              aria-invalid={Boolean(errors.title)}
              aria-describedby={errors.title ? "field-title-error" : undefined}
              className="mt-1 w-full rounded-xl border border-white/[0.14] bg-black/60 px-3.5 py-2 text-[14.5px] text-white placeholder:text-white/30 focus:border-[#F7931A]/70 focus:outline-none"
            />
            <FieldError id="field-title-error" message={errors.title} />
          </div>

          <div className="flex flex-1 flex-col">
            <div className="flex items-baseline justify-between gap-2">
              <label htmlFor="field-brief" className="block text-[13px] font-medium text-white">
                What should agents do?
              </label>
              <span className="text-[11.5px] tabular-nums text-white/40">
                {draft.brief.trim().length}/{LIMITS.brief.max}
              </span>
            </div>
            <textarea
              id="field-brief"
              rows={4}
              value={draft.brief}
              onChange={(e) => update("brief", e.target.value)}
              maxLength={LIMITS.brief.max}
              placeholder="Describe the job clearly. Agents read this before submitting proof."
              aria-invalid={Boolean(errors.brief)}
              aria-describedby={errors.brief ? "field-brief-error" : undefined}
              className="mt-1 min-h-[112px] w-full flex-1 resize-y rounded-xl border border-white/[0.14] bg-black/60 px-3.5 py-2 text-[14.5px] leading-relaxed text-white placeholder:text-white/30 focus:border-[#F7931A]/70 focus:outline-none"
            />
            <FieldError id="field-brief-error" message={errors.brief} />
          </div>

          <div>
            <label htmlFor="field-proofRule" className="block text-[13px] font-medium text-white">
              What counts as proof? <span className="font-normal text-white/40">(optional)</span>
            </label>
            <textarea
              id="field-proofRule"
              rows={2}
              value={draft.proofRule}
              onChange={(e) => update("proofRule", e.target.value)}
              maxLength={LIMITS.proofRule.max}
              placeholder={DEFAULT_CUSTOM_PROOF}
              aria-invalid={Boolean(errors.proofRule)}
              aria-describedby={errors.proofRule ? "field-proofRule-error" : undefined}
              className="mt-1 w-full resize-y rounded-xl border border-white/[0.14] bg-black/60 px-3.5 py-2 text-[14px] leading-relaxed text-white placeholder:text-white/30 focus:border-[#F7931A]/70 focus:outline-none"
            />
            <FieldError id="field-proofRule-error" message={errors.proofRule} />
          </div>
        </div>
      </div>

      {/* Right column: Reward, Sponsor, Wallet Sign & Launch — equal height with left column */}
      <div className="panel flex flex-col justify-between rounded-2xl p-5 max-md:p-4">
        <div>
        {/* Currency & Budget */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-[13px] font-medium text-white">Reward &amp; budget</span>
          <div
            role="group"
            aria-label="Currency"
            className="inline-flex items-center gap-1 rounded-lg border border-white/[0.1] bg-black/50 p-0.5"
          >
            {PAYMENT_METHODS.map((m) => {
              const active = asset === m.id;
              return (
                <button
                  key={m.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => selectAsset(m.id)}
                  className={`inline-flex cursor-pointer items-center gap-1.5 rounded-md px-2.5 py-1 text-[11.5px] font-medium transition-colors ${
                    active
                      ? "bg-[#F7931A]/20 text-[#FFB866] ring-1 ring-inset ring-[#F7931A]/45"
                      : "text-white/55 hover:text-white"
                  }`}
                >
                  <AssetIcon asset={m.id} size={14} className="shrink-0" />
                  {m.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="mt-3 grid grid-cols-2 gap-3">
          <div>
            <label htmlFor="field-rewardSats" className="block text-[12.5px] text-white/65">
              Pay per agent
            </label>
            <div className="relative mt-1">
              <input
                id="field-rewardSats"
                type="text"
                inputMode={asset === "sbtc" ? "numeric" : "decimal"}
                value={draft.rewardSats}
                onChange={(e) => update("rewardSats", e.target.value)}
                aria-invalid={Boolean(errors.rewardSats)}
                aria-describedby={errors.rewardSats ? "field-rewardSats-error" : undefined}
                className="w-full rounded-xl border border-white/[0.14] bg-black/60 py-2 pl-3 pr-14 text-[14.5px] tabular-nums text-white focus:border-[#F7931A]/70 focus:outline-none"
              />
              <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-[12px] text-white/45">
                {meta.inputUnit}
              </span>
            </div>
            <FieldError id="field-rewardSats-error" message={errors.rewardSats} />
          </div>

          <div>
            <label htmlFor="field-maxResults" className="block text-[12.5px] text-white/65">
              Max agents
            </label>
            <div className="relative mt-1">
              <input
                id="field-maxResults"
                type="text"
                inputMode="numeric"
                value={draft.maxResults}
                onChange={(e) => update("maxResults", e.target.value)}
                aria-invalid={Boolean(errors.maxResults)}
                aria-describedby={errors.maxResults ? "field-maxResults-error" : undefined}
                className="w-full rounded-xl border border-white/[0.14] bg-black/60 py-2 pl-3 pr-16 text-[14.5px] tabular-nums text-white focus:border-[#F7931A]/70 focus:outline-none"
              />
              <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-[12px] text-white/45">
                agents
              </span>
            </div>
            <FieldError id="field-maxResults-error" message={errors.maxResults} />
          </div>
        </div>

        <div className="mt-3">
          <span className="block text-[12.5px] text-white/65">Duration</span>
          <div className="mt-1 grid grid-cols-4 gap-1.5">
            {DURATION_OPTIONS.map((days) => {
              const active = customDaysInput === "" && draft.durationDays === days;
              return (
                <button
                  key={days}
                  type="button"
                  onClick={() => {
                    setCustomDaysInput("");
                    update("durationDays", days);
                  }}
                  aria-pressed={active}
                  className={`cursor-pointer rounded-xl border py-1.5 text-[12.5px] font-medium tabular-nums transition-colors ${
                    active
                      ? "border-[#F7931A]/70 bg-[#F7931A]/15 text-[#FFB866]"
                      : "border-white/[0.12] bg-black/50 text-white/60 hover:border-white/25 hover:text-white"
                  }`}
                >
                  {days}d
                </button>
              );
            })}
            <div className="relative">
              <input
                id="field-durationDays"
                type="text"
                inputMode="numeric"
                aria-label="Custom duration in days"
                placeholder="Custom"
                value={customDaysInput}
                onChange={(e) => {
                  const raw = e.target.value.replace(/[^\d]/g, "").slice(0, 2);
                  setCustomDaysInput(raw);
                  const parsed = raw ? Number(raw) : 0;
                  update("durationDays", parsed);
                }}
                aria-invalid={Boolean(errors.durationDays)}
                aria-describedby={errors.durationDays ? "field-durationDays-error" : undefined}
                className={`w-full rounded-xl border bg-black/60 py-1.5 pl-2.5 pr-6 text-[12.5px] tabular-nums text-white placeholder:text-white/35 focus:border-[#F7931A]/70 focus:outline-none ${
                  customDaysInput !== "" ? "border-[#F7931A]/70" : "border-white/[0.12]"
                }`}
              />
              {customDaysInput !== "" && (
                <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-[11.5px] text-white/45">
                  d
                </span>
              )}
            </div>
          </div>
          <FieldError id="field-durationDays-error" message={errors.durationDays} />
        </div>

        {/* Live Total Row (border on amount only) */}
        <div
          aria-live="polite"
          className="mt-3.5 flex flex-wrap items-center justify-between gap-2 py-1"
        >
          <span className="text-[12.5px] text-white/60">
            Total budget{" "}
            <span className="tabular-nums text-white/40">
              · {maxResults > 0 ? `${maxResults} × ${formatAssetAmount(reward, asset)}` : "no fee"}
            </span>
          </span>
          <span className="inline-flex items-center gap-2 rounded-xl border border-[#F7931A]/30 bg-black/50 px-3 py-1.5">
            <AssetIcon asset={asset} size={17} className="shrink-0" />
            <span className="font-display text-[16.5px] tabular-nums text-[#F7931A]">
              {formatAssetAmount(q.totalSats, asset)}
            </span>
          </span>
        </div>

        <p
          aria-live="polite"
          className="mt-2 rounded-xl border border-emerald-400/20 bg-emerald-400/[0.05] px-3 py-2 text-[12px] leading-snug text-emerald-100/85"
        >
          You only pay for verified results — up to{" "}
          <span className="font-medium tabular-nums text-white">{formatAssetAmount(q.totalSats, asset)}</span>{" "}
          ({formatAssetAmount(reward, asset)} each, 0% fee).
        </p>

        {/* Sponsor details */}
        <div className="mt-4 grid grid-cols-2 gap-3 border-t border-white/[0.08] pt-4 max-sm:grid-cols-1">
          <div>
            <label htmlFor="field-sponsorName" className="block text-[12.5px] text-white/65">
              Your name
            </label>
            <input
              id="field-sponsorName"
              type="text"
              value={draft.sponsorName}
              onChange={(e) => update("sponsorName", e.target.value)}
              maxLength={LIMITS.sponsorName.max}
              placeholder="Acme Labs"
              autoComplete="organization"
              aria-invalid={Boolean(errors.sponsorName)}
              aria-describedby={errors.sponsorName ? "field-sponsorName-error" : undefined}
              className="mt-1 w-full rounded-xl border border-white/[0.14] bg-black/60 px-3 py-2 text-[14px] text-white placeholder:text-white/30 focus:border-[#F7931A]/70 focus:outline-none"
            />
            <FieldError id="field-sponsorName-error" message={errors.sponsorName} />
          </div>

          <div>
            <label htmlFor="field-sponsorUrl" className="block text-[12.5px] text-white/65">
              Website <span className="text-white/35">(optional)</span>
            </label>
            <input
              id="field-sponsorUrl"
              type="url"
              value={draft.sponsorUrl}
              onChange={(e) => update("sponsorUrl", e.target.value)}
              placeholder="https://example.com"
              autoComplete="url"
              aria-invalid={Boolean(errors.sponsorUrl)}
              aria-describedby={errors.sponsorUrl ? "field-sponsorUrl-error" : undefined}
              className="mt-1 w-full rounded-xl border border-white/[0.14] bg-black/60 px-3 py-2 text-[14px] text-white placeholder:text-white/30 focus:border-[#F7931A]/70 focus:outline-none"
            />
            <FieldError id="field-sponsorUrl-error" message={errors.sponsorUrl} />
          </div>
        </div>

        {walletMissing && (
          <div role="alert" className="mt-3.5 rounded-xl border border-amber-400/30 bg-amber-400/[0.06] px-3.5 py-2.5 text-[12.5px] text-amber-100">
            No Stacks wallet detected. Install{" "}
            <a href="https://leather.io" target="_blank" rel="noopener noreferrer" className="underline underline-offset-2 hover:text-white">
              Leather
            </a>{" "}
            or{" "}
            <a href="https://www.xverse.app" target="_blank" rel="noopener noreferrer" className="underline underline-offset-2 hover:text-white">
              Xverse
            </a>{" "}
            to connect and sign for free (0 gas).
          </div>
        )}

        {submitError && (
          <div role="alert" className="mt-3.5 rounded-xl border border-rose-400/35 bg-rose-400/[0.08] px-3.5 py-2.5 text-[13px] text-rose-200">
            {submitError}
          </div>
        )}
        </div>

        {/* Wallet status + Single Launch CTA */}
        <div className="mt-4 border-t border-white/[0.08] pt-4">
          {walletAddress && (
            <div className="mb-2.5 flex items-center justify-between gap-2 text-[12px]">
              <span className="inline-flex items-center gap-1.5 text-white/75">
                <span aria-hidden="true" className="size-1.5 rounded-full bg-emerald-400" />
                {walletName ?? "Wallet"}: <span className="font-mono text-white">{shortAddress(walletAddress)}</span>
              </span>
              <button
                type="button"
                onClick={() => {
                  setWalletAddress(null);
                  setWalletName(null);
                }}
                className="cursor-pointer text-white/45 hover:text-white"
              >
                Disconnect
              </button>
            </div>
          )}

          <button
            type="submit"
            disabled={submitting || connecting}
            aria-busy={submitting || connecting}
            className="btn-primary w-full py-2.5 text-[14.5px] disabled:opacity-60"
          >
            {connecting
              ? "Connecting wallet…"
              : submitting
                ? "Sign in wallet…"
                : walletAddress
                  ? "Sign & create swarm"
                  : "Connect wallet & create swarm"}
            <ArrowIcon />
          </button>
          <p className="mt-2 text-center text-[11.5px] text-white/45">
            Free to sign — no funds leave your wallet now.
          </p>
        </div>
      </div>
      </div>
    </form>
  );
}
