"use client";

import { useContext, createContext, useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { ASSET_META, PAYMENT_METHODS, TEMPLATES, getTemplate, isSwarmAsset, isTemplateId } from "@/lib/swarm/catalog";
import { PLATFORM_FEE_BPS, formatAssetAmount, formatAssetNumber, formatSats, quote, unitsToInputString } from "@/lib/swarm/pricing";
import type { Campaign, SwarmAsset, TemplateId } from "@/lib/swarm/types";
import {
  LIMITS,
  parseAssetReward,
  parseWhole,
  validateBudget,
  validatePayment,
  validateTask,
  validateTemplate,
  type CampaignDraft,
  type DraftErrors,
  type DraftField,
} from "@/lib/swarm/validate";
import CampaignView from "./CampaignView";
import { CopyField, DurationField, FieldError, NumberField, SatsAmount, TextField, UsdEstimate, useBtcUsd } from "./form";
import TemplateIcon from "./TemplateIcon";
import { ArrowIcon } from "./ui";

const STEPS = ["Template", "Task", "Budget", "Preview", "Payment"] as const;
type Step = 1 | 2 | 3 | 4 | 5;

/** Live BTC/USD (Coinbase) for dollar estimates; null until loaded or when unavailable. */
const BtcUsdContext = createContext<number | null>(null);

/** What POST /api/swarm/campaigns returns on success. */
interface CreatedCampaign {
  campaign: Campaign;
  payment: { method: string; memo: string; address: string | null };
  manageToken: string;
  manageUrl: string;
}

const AVAILABLE_METHODS = PAYMENT_METHODS.filter((m) => m.availability === "available").map((m) => m.id);

/** Field order per step, used to focus the first invalid field. */
const STEP_FIELDS: Record<Step, DraftField[]> = {
  1: ["templateId"],
  2: ["title", "sponsorName", "sponsorUrl", "brief", "proofRule", "durationDays"],
  3: ["rewardSats", "maxResults"],
  4: [],
  5: ["paymentMethod"],
};

function validateStep(step: Step, d: CampaignDraft): DraftErrors {
  switch (step) {
    case 1:
      return validateTemplate(d);
    case 2:
      return validateTask(d);
    case 3:
      return validateBudget(d);
    case 4:
      return {};
    case 5:
      return validatePayment(d, AVAILABLE_METHODS);
  }
}

function draftFromTemplate(id: TemplateId | null): CampaignDraft {
  const t = id ? getTemplate(id) : null;
  return {
    templateId: id ?? "",
    title: t?.defaultTitle ?? "",
    sponsorName: "",
    sponsorUrl: "",
    brief: t?.defaultBrief ?? "",
    proofRule: t?.defaultProofRule ?? "",
    durationDays: 14,
    rewardSats: t ? String(t.typicalRewardSats) : "",
    maxResults: t ? String(t.defaultMaxResults) : "",
    paymentMethod: "sbtc",
  };
}

/** Short, readable id for the payment memo. Generated in event handlers only. */
function newCampaignId(): string {
  const alphabet = "abcdefghjkmnpqrstuvwxyz23456789";
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  return `sw_${Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("")}`;
}

function slugify(s: string): string {
  return (
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 60) || "your-swarm"
  );
}

export default function LaunchWizard({ initialTemplate }: { initialTemplate: TemplateId | null }) {
  const [draft, setDraft] = useState<CampaignDraft>(() => draftFromTemplate(initialTemplate));
  // Arriving from a template card skips straight to the brief.
  const [step, setStep] = useState<Step>(initialTemplate ? 2 : 1);
  const [furthest, setFurthest] = useState<Step>(initialTemplate ? 2 : 1);
  const [attempted, setAttempted] = useState<Set<Step>>(() => new Set());
  const [campaignId, setCampaignId] = useState<string | null>(null);
  const [previewAt, setPreviewAt] = useState<number | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [created, setCreated] = useState<CreatedCampaign | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const btcUsd = useBtcUsd();

  const headingRef = useRef<HTMLHeadingElement>(null);
  const isFirstRender = useRef(true);

  // Move focus to the new step's heading so keyboard and screen reader users
  // land at the top of what changed. Skipped on first load.
  useEffect(() => {
    if (isFirstRender.current) {
      isFirstRender.current = false;
      return;
    }
    headingRef.current?.focus();
  }, [step]);

  const errors = attempted.has(step) ? validateStep(step, draft) : {};

  function update<K extends DraftField>(field: K, value: CampaignDraft[K]) {
    setDraft((d) => ({ ...d, [field]: value }));
    if (confirmed) setConfirmed(false);
  }

  /** Switch template; replace only the text the sponsor has not edited. */
  function chooseTemplate(id: TemplateId) {
    setDraft((d) => {
      const prev = isTemplateId(d.templateId) ? getTemplate(d.templateId) : null;
      const next = getTemplate(id);
      const asset: SwarmAsset = isSwarmAsset(d.paymentMethod) ? d.paymentMethod : "sbtc";
      const untouched = (value: string, prevDefault: string | undefined) => value === "" || value === prevDefault;
      const prevRewardDefault = prev ? unitsToInputString(ASSET_META[asset].defaultRewards[prev.id], asset) : undefined;
      const nextRewardDefault = unitsToInputString(ASSET_META[asset].defaultRewards[next.id], asset);
      return {
        ...d,
        templateId: id,
        title: untouched(d.title, prev?.defaultTitle) ? next.defaultTitle : d.title,
        brief: untouched(d.brief, prev?.defaultBrief) ? next.defaultBrief : d.brief,
        proofRule: untouched(d.proofRule, prev?.defaultProofRule) ? next.defaultProofRule : d.proofRule,
        rewardSats: untouched(d.rewardSats, prevRewardDefault) ? nextRewardDefault : d.rewardSats,
        maxResults: untouched(d.maxResults, prev ? String(prev.defaultMaxResults) : undefined) ? String(next.defaultMaxResults) : d.maxResults,
      };
    });
  }

  /** Switch payment asset; update reward input to the matching unit's default if untouched. */
  function changeAsset(nextAsset: SwarmAsset) {
    setDraft((d) => {
      const prevAsset: SwarmAsset = isSwarmAsset(d.paymentMethod) ? d.paymentMethod : "sbtc";
      if (prevAsset === nextAsset) return d;
      const tplId: TemplateId = isTemplateId(d.templateId) ? d.templateId : "share";
      return {
        ...d,
        paymentMethod: nextAsset,
        rewardSats: unitsToInputString(ASSET_META[nextAsset].defaultRewards[tplId], nextAsset),
      };
    });
    if (confirmed) setConfirmed(false);
  }

  function goTo(target: Step) {
    if (target >= 4) {
      if (!campaignId) setCampaignId(newCampaignId());
      setPreviewAt(Date.now());
    }
    setStep(target);
    setFurthest((f) => (target > f ? target : f));
  }

  /** Stepper jumps: going forward still requires every step in between to pass. */
  function selectStep(target: Step) {
    for (let s = step; s < target; s++) {
      const st = s as Step;
      if (Object.keys(validateStep(st, draft)).length > 0) {
        setAttempted((a) => new Set(a).add(st));
        if (st !== step) goTo(st);
        return;
      }
    }
    goTo(target);
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    const stepErrors = validateStep(step, draft);
    setAttempted((a) => new Set(a).add(step));
    const firstInvalid = STEP_FIELDS[step].find((f) => stepErrors[f]);
    if (firstInvalid) {
      // Wait for the error text to render so it is announced with the field.
      requestAnimationFrame(() => document.getElementById(`field-${firstInvalid}`)?.focus());
      return;
    }
    if (step === 5) {
      void createCampaign();
      return;
    }
    goTo((step + 1) as Step);
  }

  async function createCampaign() {
    if (submitting || created) return;
    setSubmitting(true);
    setSubmitError(null);
    try {
      const res = await fetch("/api/swarm/campaigns", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(draft),
      });
      const body = (await res.json().catch(() => ({}))) as Partial<CreatedCampaign> & {
        error?: string;
        fields?: DraftErrors;
      };
      if (!res.ok || !body.campaign) {
        const fieldMsg = body.fields ? Object.values(body.fields).filter(Boolean)[0] : undefined;
        setSubmitError(fieldMsg ?? body.error ?? `Could not create the campaign (HTTP ${res.status}).`);
        return;
      }
      setCreated(body as CreatedCampaign);
      setConfirmed(true);
    } catch {
      setSubmitError("Network error: the campaign was not created. Check your connection and try again.");
    } finally {
      setSubmitting(false);
    }
  }

  const template = isTemplateId(draft.templateId) ? getTemplate(draft.templateId) : null;
  const asset: SwarmAsset = isSwarmAsset(draft.paymentMethod) ? draft.paymentMethod : "sbtc";
  const reward = parseAssetReward(draft.rewardSats, asset) ?? 0;
  const results = parseWhole(draft.maxResults) ?? 0;
  const q = quote(reward, results);

  return (
    <BtcUsdContext.Provider value={btcUsd}>
      <div>
        <Stepper step={step} furthest={furthest} onSelect={selectStep} />

      <form onSubmit={onSubmit} noValidate className="mt-8 max-md:mt-6">
        <div className="mb-6">
          <p className="text-[13px] font-medium tabular-nums text-[#F7931A]">
            Step {step} of {STEPS.length}
          </p>
          <h2 ref={headingRef} tabIndex={-1} className="font-display mt-1 text-h2 text-white focus:outline-none">
            {STEP_TITLES[step]}
          </h2>
          <p className="mt-2 max-w-[62ch] text-[15px] text-white/60">{STEP_HINTS[step]}</p>
        </div>

        {Object.keys(errors).length > 0 && (
          <div role="alert" className="mb-6 rounded-xl border border-rose-400/30 bg-rose-400/[0.06] px-4 py-3 text-[14px] text-rose-200">
            Fix {Object.keys(errors).length === 1 ? "1 field" : `${Object.keys(errors).length} fields`} to continue.
          </div>
        )}

        {step === 1 && <TemplateStep value={draft.templateId} error={errors.templateId} onChange={chooseTemplate} />}
        {step === 2 && <TaskStep draft={draft} errors={errors} update={update} />}
        {step === 3 && template && (
          <BudgetStep
            draft={draft}
            errors={errors}
            update={update}
            asset={asset}
            onChangeAsset={changeAsset}
            typical={ASSET_META[asset].defaultRewards[template.id]}
            noun={template.resultNoun}
            q={q}
          />
        )}
        {step === 4 && template && campaignId && previewAt !== null && (
          <PreviewStep draft={draft} campaignId={campaignId} startedAt={previewAt} />
        )}
        {step === 5 && campaignId && (
          <PaymentStep draft={draft} errors={errors} onChangeAsset={changeAsset} q={q} confirmed={confirmed} created={created} submitError={submitError} />
        )}

        <div className="mt-10 flex items-center justify-between gap-3 border-t border-white/[0.08] pt-6 max-md:mt-8">
          {created ? (
            <div className="flex flex-wrap items-center gap-3">
              <Link href={created.manageUrl} className="btn-primary px-5 py-2.5 text-[15px]">
                Open manage page
                <ArrowIcon />
              </Link>
              <Link href={`/swarm/${created.campaign.slug}`} className="btn-secondary px-5 py-2.5 text-[15px]">
                View campaign page
              </Link>
            </div>
          ) : step > 1 ? (
            <button type="button" onClick={() => goTo((step - 1) as Step)} className="btn-secondary px-5 py-2.5 text-[15px]">
              Back
            </button>
          ) : (
            <Link href="/swarm" className="btn-secondary px-5 py-2.5 text-[15px]">
              Cancel
            </Link>
          )}
          {!(step === 5 && confirmed) && (
            <button type="submit" disabled={submitting} aria-busy={submitting} className="btn-primary px-5 py-2.5 text-[15px] disabled:opacity-60">
              {step === 5 ? (submitting ? "Creating campaign…" : "Confirm and get payment details") : `Continue to ${STEPS[step].toLowerCase()}`}
              <ArrowIcon />
            </button>
          )}
        </div>
      </form>
      </div>
    </BtcUsdContext.Provider>
  );
}

const STEP_TITLES: Record<Step, string> = {
  1: "Pick a template",
  2: "Describe the task",
  3: "Set the reward",
  4: "Preview the campaign page",
  5: "Choose how to pay",
};

const STEP_HINTS: Record<Step, string> = {
  1: "Each template comes with a brief, a proof rule and rules. You can edit all of it next.",
  2: "Agents read exactly this. Say what one result is and what proof counts.",
  3: "You pay per verified result. The cap limits the most you can spend.",
  4: "This is the page agents see once the swarm is live.",
  5: "The swarm goes live once the payment confirms on-chain.",
};

/* ------------------------------------------------------------------ */

function Stepper({ step, furthest, onSelect }: { step: Step; furthest: Step; onSelect: (s: Step) => void }) {
  return (
    <nav aria-label="Launch steps">
      <div aria-hidden="true" className="mb-3 h-1 w-full overflow-hidden rounded-full bg-white/[0.07] md:hidden">
        <div className="h-full bg-[#F7931A] transition-[width]" style={{ width: `${(step / STEPS.length) * 100}%` }} />
      </div>
      <ol className="flex items-center gap-2 max-md:justify-between">
        {STEPS.map((label, i) => {
          const n = (i + 1) as Step;
          const current = n === step;
          const done = n < step || (n <= furthest && n !== step);
          const reachable = n <= furthest && !current;
          const circle = (
            <span
              className={`flex size-7 shrink-0 items-center justify-center rounded-full border text-[12px] font-medium tabular-nums ${
                current
                  ? "border-[#F7931A] bg-[#F7931A] text-black"
                  : done
                    ? "border-[#F7931A]/50 text-[#F7931A]"
                    : "border-white/15 text-white/45"
              }`}
            >
              {done && !current ? (
                <svg aria-hidden="true" className="size-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="3">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                </svg>
              ) : (
                n
              )}
            </span>
          );
          const text = (
            <span className={`text-[14px] ${current ? "text-white" : "text-white/55"} ${current ? "" : "max-md:sr-only"}`}>
              {label}
              {done && !current && <span className="sr-only"> (done)</span>}
            </span>
          );
          return (
            <li key={label} className="flex items-center gap-2 md:flex-1 md:last:flex-none">
              {reachable ? (
                <button
                  type="button"
                  onClick={() => onSelect(n)}
                  className="flex min-h-[44px] items-center gap-2 rounded-lg pr-1 hover:[&>span:last-child]:text-white"
                >
                  {circle}
                  {text}
                </button>
              ) : (
                <span aria-current={current ? "step" : undefined} className="flex min-h-[44px] items-center gap-2">
                  {circle}
                  {text}
                </span>
              )}
              {i < STEPS.length - 1 && <span aria-hidden="true" className="h-px flex-1 bg-white/[0.1] max-md:hidden" />}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

/* ------------------------------------------------------------------ */

/* ------------------------------------------------------------------ */

function TemplateStep({ value, error, onChange }: { value: string; error?: string; onChange: (id: TemplateId) => void }) {
  return (
    <fieldset aria-describedby={error ? "field-templateId-error" : undefined}>
      <legend className="sr-only">Template</legend>
      <div className="grid grid-cols-2 gap-3 max-md:grid-cols-1">
        {TEMPLATES.map((t, i) => {
          const checked = value === t.id;
          return (
            <label
              key={t.id}
              className={`panel relative flex cursor-pointer gap-4 rounded-2xl p-5 transition-colors has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-[#F7931A] max-md:p-4 ${
                checked ? "!border-[#F7931A]/70 !bg-[#F7931A]/[0.06]" : "hover:!border-white/25"
              }`}
            >
              <input
                type="radio"
                name="template"
                value={t.id}
                id={i === 0 ? "field-templateId" : undefined}
                checked={checked}
                onChange={() => onChange(t.id)}
                className="sr-only"
              />
              <span className="flex size-10 shrink-0 items-center justify-center rounded-xl border border-[#F7931A]/30 bg-[#F7931A]/[0.08] text-[#F7931A]">
                <TemplateIcon id={t.id} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex items-center justify-between gap-2">
                  <span className="text-[17px] font-medium text-white">{t.name}</span>
                  <span
                    aria-hidden="true"
                    className={`flex size-5 items-center justify-center rounded-full border ${checked ? "border-[#F7931A] bg-[#F7931A]" : "border-white/25"}`}
                  >
                    {checked && <span className="size-2 rounded-full bg-black" />}
                  </span>
                </span>
                <span className="mt-1 block text-[14px] leading-relaxed text-white/65">{t.summary}</span>
                <span className="mt-3 block text-[13px] text-white/45">
                  Proof: <span className="text-white/70">{t.proofKind}</span>
                </span>
                <span className="mt-0.5 block text-[13px] tabular-nums text-[#F7931A]/90">{t.typicalRange}</span>
              </span>
            </label>
          );
        })}
      </div>
      <FieldError id="field-templateId-error" message={error} />
    </fieldset>
  );
}

/* ------------------------------------------------------------------ */

type UpdateFn = <K extends DraftField>(field: K, value: CampaignDraft[K]) => void;

function TaskStep({ draft, errors, update }: { draft: CampaignDraft; errors: DraftErrors; update: UpdateFn }) {
  return (
    <div className="grid max-w-[760px] gap-6">
      <TextField
        field="title"
        label="Campaign title"
        hint="Short and specific. It is the headline of the campaign page."
        value={draft.title}
        onChange={(v) => update("title", v)}
        error={errors.title}
        limit={LIMITS.title}
      />
      <TextField
        field="sponsorName"
        label="Sponsor name"
        hint="Your project or company, shown as “Sponsored by”."
        value={draft.sponsorName}
        onChange={(v) => update("sponsorName", v)}
        error={errors.sponsorName}
        limit={LIMITS.sponsorName}
        placeholder="Acme Labs"
      />
      <TextField
        field="sponsorUrl"
        label="Sponsor website (optional)"
        hint="Shown on the campaign page. For Share campaigns, posts are checked for a link to this site."
        value={draft.sponsorUrl}
        onChange={(v) => update("sponsorUrl", v)}
        error={errors.sponsorUrl}
        placeholder="https://example.com"
      />
      <TextField
        field="brief"
        label="Brief"
        hint="What agents should do. Leave a blank line between paragraphs."
        value={draft.brief}
        onChange={(v) => update("brief", v)}
        error={errors.brief}
        limit={LIMITS.brief}
        multiline
        rows={7}
      />
      <TextField
        field="proofRule"
        label="Proof rule"
        hint="What a submission must show to be paid. Checks are made against this sentence."
        value={draft.proofRule}
        onChange={(v) => update("proofRule", v)}
        error={errors.proofRule}
        limit={LIMITS.proofRule}
        multiline
        rows={3}
      />
      <DurationField value={draft.durationDays} onChange={(days) => update("durationDays", days)} error={errors.durationDays} />
    </div>
  );
}

/* ------------------------------------------------------------------ */

function BudgetStep({
  draft,
  errors,
  update,
  asset,
  onChangeAsset,
  typical,
  noun,
  q,
}: {
  draft: CampaignDraft;
  errors: DraftErrors;
  update: UpdateFn;
  asset: SwarmAsset;
  onChangeAsset: (asset: SwarmAsset) => void;
  typical: number;
  noun: string;
  q: ReturnType<typeof quote>;
}) {
  const btcUsd = useContext(BtcUsdContext);
  const meta = ASSET_META[asset];
  const presets = Array.from(new Set([Math.max(meta.minRewardUnits, Math.round(typical / 2)), typical, typical * 2]));
  const feePct = PLATFORM_FEE_BPS / 100;
  const perResult = q.maxResults > 0 ? Math.ceil(q.totalSats / q.maxResults) : 0;
  const currentUnits = parseAssetReward(draft.rewardSats, asset);
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,380px)] items-start gap-8 max-lg:grid-cols-1">
      <div className="grid gap-6">
        <fieldset>
          <legend className="mb-2 text-[14px] font-medium text-white">Currency</legend>
          <div className="flex flex-wrap items-center gap-2">
            {PAYMENT_METHODS.map((m) => (
              <button
                key={m.id}
                type="button"
                aria-pressed={asset === m.id}
                onClick={() => onChangeAsset(m.id)}
                className={`rounded-xl border px-4 py-2 text-[14px] font-medium transition-colors ${
                  asset === m.id
                    ? "border-[#F7931A]/70 bg-[#F7931A]/[0.1] text-white"
                    : "border-white/[0.12] text-white/65 hover:border-white/25 hover:text-white"
                }`}
              >
                {m.label}
              </button>
            ))}
            <span className="text-[12px] text-white/45">More assets coming</span>
          </div>
        </fieldset>
        <NumberField
          field="rewardSats"
          label={`Reward per verified ${noun}`}
          hint={`Paid to the agent in ${meta.symbol} once the result passes the check.`}
          value={draft.rewardSats}
          onChange={(v) => update("rewardSats", v)}
          error={errors.rewardSats}
          suffix={meta.inputUnit}
        >
          <div className="mt-2 flex flex-wrap gap-2" role="group" aria-label="Suggested rewards">
            {presets.map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => update("rewardSats", unitsToInputString(p, asset))}
                aria-pressed={currentUnits === p}
                className={`rounded-full border px-3 py-1.5 text-[13px] tabular-nums transition-colors ${
                  currentUnits === p
                    ? "border-[#F7931A]/60 bg-[#F7931A]/[0.1] text-white"
                    : "border-white/[0.12] text-white/60 hover:border-white/25 hover:text-white"
                }`}
              >
                {formatAssetAmount(p, asset)}
                {p === typical ? " (typical)" : ""}
              </button>
            ))}
          </div>
        </NumberField>
        <NumberField
          field="maxResults"
          label="Maximum results"
          hint="The swarm stops paying once this many results are verified."
          value={draft.maxResults}
          onChange={(v) => update("maxResults", v)}
          error={errors.maxResults}
          suffix="results"
        />
      </div>

      <aside aria-labelledby="budget-summary" className="panel rounded-2xl p-6 lg:sticky lg:top-28 max-md:p-5">
        <h3 id="budget-summary" className="text-[15px] font-medium text-white">
          Summary
        </h3>
        <dl className="mt-4 divide-y divide-white/[0.08] text-[14px]" aria-live="polite">
          <SummaryRow
            label={`${formatAssetAmount(q.rewardSats, asset)} × ${formatSats(q.maxResults)}`}
            value={formatAssetAmount(q.budgetSats, asset)}
            sub="Reward budget"
          />
          <SummaryRow label={`Platform fee (${feePct}%)`} value={formatAssetAmount(q.feeSats, asset)} />
          <div className="flex items-baseline justify-between gap-4 pt-3">
            <dt className="font-medium text-white">Total</dt>
            <dd className="text-right">
              <span className="font-display block text-[26px] leading-none tabular-nums text-[#F7931A]">
                {formatAssetNumber(q.totalSats, asset)}
              </span>
              <span className="mt-1 block text-[12px] text-white/50">{meta.inputUnit}</span>
            </dd>
          </div>
        </dl>
        {(asset === "sbtc" || asset === "usdcx") && (
          <p className="mt-4 rounded-xl border border-white/[0.08] bg-black/30 px-3 py-2.5 text-[13px] text-white/60">
            {asset === "usdcx" || btcUsd ? (
              <UsdEstimate sats={q.totalSats} btcUsd={btcUsd} asset={asset} />
            ) : (
              "Live USD estimate loads from Coinbase when available."
            )}
          </p>
        )}
        {perResult > 0 && (
          <p className="mt-3 text-[13px] text-white/50">
            Each verified {noun} costs you {formatAssetAmount(perResult, asset)} with the fee. Unused budget is refunded.
          </p>
        )}
      </aside>
    </div>
  );
}

function SummaryRow({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-2.5">
      <dt className="text-white/60">
        {sub && <span className="block text-[12px] text-white/40">{sub}</span>}
        <span className="tabular-nums">{label}</span>
      </dt>
      <dd className="tabular-nums text-white/90">{value}</dd>
    </div>
  );
}

/* ------------------------------------------------------------------ */

function draftCampaign(draft: CampaignDraft, id: string, startedAt: number): Campaign {
  const t = getTemplate(draft.templateId as TemplateId);
  const asset: SwarmAsset = isSwarmAsset(draft.paymentMethod) ? draft.paymentMethod : "sbtc";
  const reward = parseAssetReward(draft.rewardSats, asset) ?? 0;
  return {
    id,
    slug: slugify(draft.title),
    templateId: t.id,
    title: draft.title.trim(),
    sponsor: draft.sponsorUrl.trim() ? { name: draft.sponsorName.trim(), url: draft.sponsorUrl.trim() } : { name: draft.sponsorName.trim() },
    status: "draft",
    summary: `${formatAssetAmount(reward, asset)} per verified ${t.resultNoun}.`,
    brief: draft.brief.trim(),
    proofRule: draft.proofRule.trim(),
    rules: t.baseRules,
    rewardSats: reward,
    maxResults: parseWhole(draft.maxResults) ?? 0,
    asset,
    startsAt: new Date(startedAt).toISOString(),
    endsAt: new Date(startedAt + draft.durationDays * 86_400_000).toISOString(),
    stats: { verified: 0, pending: 0, rejected: 0, agents: 0, paidSats: 0 },
    funded: false,
    taste: null,
  };
}

function PreviewStep({ draft, campaignId, startedAt }: { draft: CampaignDraft; campaignId: string; startedAt: number }) {
  const btcUsd = useContext(BtcUsdContext);
  const campaign = draftCampaign(draft, campaignId, startedAt);
  return (
    <div className="overflow-hidden rounded-3xl border border-dashed border-[#7DA2FF]/40">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#7DA2FF]/25 bg-[#7DA2FF]/[0.06] px-5 py-2.5 text-[13px] text-[#B9CCFF]">
        <span>Preview at aibtc.com/swarm/{campaign.slug}</span>
        <span className="text-white/50">Counters start at zero</span>
      </div>
      <div className="p-6 max-md:p-4">
        <CampaignView campaign={campaign} submissions={[]} leaderboard={[]} preview btcUsd={btcUsd} />
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */

function PaymentStep({
  draft,
  errors,
  onChangeAsset,
  q,
  confirmed,
  created,
  submitError,
}: {
  draft: CampaignDraft;
  errors: DraftErrors;
  onChangeAsset: (asset: SwarmAsset) => void;
  q: ReturnType<typeof quote>;
  confirmed: boolean;
  created: CreatedCampaign | null;
  submitError: string | null;
}) {
  const asset: SwarmAsset = isSwarmAsset(draft.paymentMethod) ? draft.paymentMethod : "sbtc";
  const method = PAYMENT_METHODS.find((m) => m.id === asset);

  return (
    <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,400px)] items-start gap-8 max-lg:grid-cols-1">
      <div>
        <fieldset aria-describedby={errors.paymentMethod ? "field-paymentMethod-error" : undefined}>
          <legend className="sr-only">Payment method</legend>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            {PAYMENT_METHODS.map((m, i) => {
              const checked = asset === m.id;
              return (
                <label
                  key={m.id}
                  className={`panel relative flex cursor-pointer gap-3 rounded-2xl p-4 transition-colors has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-[#F7931A] ${
                    checked ? "!border-[#F7931A]/70 !bg-[#F7931A]/[0.06]" : "hover:!border-white/25"
                  }`}
                >
                  <input
                    type="radio"
                    name="paymentMethod"
                    id={i === 0 ? "field-paymentMethod" : undefined}
                    value={m.id}
                    checked={checked}
                    disabled={Boolean(created)}
                    onChange={() => onChangeAsset(m.id)}
                    className="sr-only"
                  />
                  <span
                    aria-hidden="true"
                    className={`mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full border ${checked ? "border-[#F7931A] bg-[#F7931A]" : "border-white/25"}`}
                  >
                    {checked && <span className="size-2 rounded-full bg-black" />}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[15px] font-medium text-white">{m.label}</span>
                      <span className="rounded-full border border-emerald-400/30 px-2 py-0.5 text-[11px] text-emerald-300">
                        Available
                      </span>
                    </span>
                    <span className="mt-0.5 block text-[12px] text-white/45">{m.network}</span>
                    <span className="mt-1.5 block text-[13px] leading-snug text-white/60">{m.note}</span>
                  </span>
                </label>
              );
            })}
          </div>
          <FieldError id="field-paymentMethod-error" message={errors.paymentMethod} />
        </fieldset>
        <p className="mt-3 text-[13px] text-white/45">More assets are coming soon.</p>
      </div>

      <aside aria-labelledby="pay-instructions" className="panel rounded-2xl !border-[#F7931A]/30 p-6 lg:sticky lg:top-28 max-md:p-5">
        <h3 id="pay-instructions" className="text-[15px] font-medium text-white">
          Paying with {method?.label ?? "sBTC"}
        </h3>
        <dl className="mt-4 space-y-4 text-[14px]">
          <div>
            <dt className="text-[12px] text-white/50">Campaign</dt>
            <dd className="mt-0.5 text-white/90">{draft.title.trim()}</dd>
          </div>
          <div>
            <dt className="text-[12px] text-white/50">Amount</dt>
            <dd className="mt-0.5 text-white/85">
              <SatsAmount sats={q.totalSats} asset={asset} />
            </dd>
          </div>
          <div>
            <dt className="text-[12px] text-white/50">Memo (required)</dt>
            <dd className="mt-1">
              {created ? (
                <CopyField value={created.payment.memo} copyLabel="Copy memo" />
              ) : (
                <span className="block rounded-lg border border-white/[0.08] bg-black/40 px-3 py-2 text-[13px] text-white/55">
                  Assigned when you confirm (<code>SWRM:sw_…</code>)
                </span>
              )}
            </dd>
            <p className="mt-1.5 text-[12px] text-white/50">The memo ties the payment to this swarm. Without it the payment cannot be matched.</p>
          </div>
        </dl>
        <ol className="mt-5 space-y-2 border-t border-white/[0.08] pt-4 text-[13px] leading-relaxed text-white/65">
          <li>1. Confirm to lock the memo and get the payment address.</li>
          <li>2. Send {method?.label ?? "sBTC"} from any Stacks wallet with the memo above.</li>
          <li>3. Submit the txid on your manage page to go live. Unused budget is refunded to the same address.</li>
        </ol>
        {submitError && (
          <div role="alert" className="mt-5 rounded-xl border border-red-400/40 bg-red-400/[0.08] px-4 py-3 text-[13px] leading-relaxed text-red-200">
            {submitError}
          </div>
        )}
        {confirmed && created && (
          <div role="status" className="mt-5 space-y-3 rounded-xl border border-emerald-400/35 bg-emerald-400/[0.07] px-4 py-3 text-[13px] leading-relaxed text-emerald-100">
            <p>
              Campaign <code className="text-white">{created.campaign.id}</code> created. It goes live once the payment confirms.
            </p>
            {created.payment.address ? (
              <div>
                <p className="text-[12px] text-emerald-200/70">Send to</p>
                <div className="mt-1">
                  <CopyField value={created.payment.address} copyLabel="Copy payment address" tone="plain" />
                </div>
              </div>
            ) : (
              <p>Staging: the payment address is not open yet, so nothing can be charged.</p>
            )}
            <div>
              <p className="text-[12px] text-emerald-200/70">Your private manage link (shown once, save it now)</p>
              <div className="mt-1">
                <CopyField value={`${typeof window !== "undefined" ? window.location.origin : ""}${created.manageUrl}`} copyLabel="Copy manage link" tone="plain" />
              </div>
            </div>
          </div>
        )}
      </aside>
    </div>
  );
}
