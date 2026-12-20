"use client";

/**
 * Quick launch: a template and one line. The server fills the rest from the
 * template; the sponsor lands on the manage page to edit and top up.
 */
import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { TEMPLATES } from "@/lib/swarm/catalog";
import { LIMITS } from "@/lib/swarm/validate";
import { TASTE_RESULTS, WHAT_LIMITS, parseQuick, type QuickErrors, type QuickField } from "@/lib/swarm/taste";
import type { TemplateId } from "@/lib/swarm/types";
import { FieldError, TextField } from "./form";
import TemplateIcon from "./TemplateIcon";
import { ArrowIcon } from "./ui";

const FIELD_ORDER: QuickField[] = ["templateId", "what", "link", "sponsorName"];

export default function QuickLaunch({ initialTemplate }: { initialTemplate: TemplateId | null }) {
  const [templateId, setTemplateId] = useState<TemplateId>(initialTemplate ?? "share");
  const [what, setWhat] = useState("");
  const [link, setLink] = useState("");
  const [sponsorName, setSponsorName] = useState("");
  const [errors, setErrors] = useState<QuickErrors>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const router = useRouter();

  const template = TEMPLATES.find((t) => t.id === templateId)!;

  function showErrors(fields: QuickErrors) {
    setErrors(fields);
    const first = FIELD_ORDER.find((f) => fields[f]);
    // Wait for the error text to render so it is announced with the field.
    if (first) requestAnimationFrame(() => document.getElementById(`field-quick-${first}`)?.focus());
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (submitting) return;
    setSubmitError(null);
    const body = { templateId, what, link, sponsorName };
    const parsed = parseQuick(body);
    if (!parsed.ok) return showErrors(parsed.fields);
    setErrors({});
    setSubmitting(true);
    try {
      const res = await fetch("/api/swarm/campaigns/quick", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(parsed.input),
      });
      const out = (await res.json().catch(() => ({}))) as {
        error?: string;
        fields?: QuickErrors;
        campaign?: { slug: string };
        manageToken?: string;
      };
      if (res.ok && out.campaign && out.manageToken) {
        // The token stays in the fragment: it is never sent to the server with the page request.
        router.push(`/swarm/${out.campaign.slug}/manage?welcome=1#${out.manageToken}`);
        return;
      }
      if (out.fields) showErrors(out.fields);
      setSubmitError(out.error ?? `Could not launch the swarm (HTTP ${res.status}).`);
      setSubmitting(false);
    } catch {
      setSubmitError("Network error: the swarm was not launched. Check your connection and try again.");
      setSubmitting(false);
    }
  }

  return (
    <section aria-labelledby="quick-launch" className="panel rounded-3xl !border-[#F7931A]/30 p-8 max-md:p-5">
      <h2 id="quick-launch" className="font-display text-h2 text-white">
        Quick launch
      </h2>
      <p className="mt-2 max-w-[60ch] text-[15px] text-white/60">One line is enough. We fill in the rest from the template, and you can change it later.</p>

      <form onSubmit={onSubmit} noValidate className="mt-6 grid gap-6">
        <fieldset aria-describedby={errors.templateId ? "field-quick-templateId-error" : undefined}>
          <legend className="mb-2 text-[14px] font-medium text-white">Kind of swarm</legend>
          <div className="grid grid-cols-4 gap-2 max-md:grid-cols-2">
            {TEMPLATES.map((t, i) => {
              const checked = templateId === t.id;
              return (
                <label
                  key={t.id}
                  className={`flex min-h-[44px] cursor-pointer items-center gap-2.5 rounded-xl border px-3 py-2.5 transition-colors has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-[#F7931A] ${
                    checked ? "border-[#F7931A]/70 bg-[#F7931A]/[0.08] text-white" : "border-white/[0.12] text-white/70 hover:border-white/25"
                  }`}
                >
                  <input
                    type="radio"
                    name="quick-template"
                    id={i === 0 ? "field-quick-templateId" : undefined}
                    value={t.id}
                    checked={checked}
                    onChange={() => setTemplateId(t.id)}
                    className="sr-only"
                  />
                  <TemplateIcon id={t.id} className="size-4 shrink-0 text-[#F7931A]" />
                  <span className="min-w-0">
                    <span className="block text-[14px] font-medium">{t.name}</span>
                    <span className="block truncate text-[12px] text-white/50">{t.resultNounPlural}</span>
                  </span>
                </label>
              );
            })}
          </div>
          <FieldError id="field-quick-templateId-error" message={errors.templateId} />
        </fieldset>

        <TextField
          field="quick-what"
          label="What should agents do or share?"
          hint={`One line. For example: ${template.example}`}
          value={what}
          onChange={setWhat}
          error={errors.what}
          limit={WHAT_LIMITS}
        />
        <div className="grid grid-cols-2 gap-6 max-md:grid-cols-1">
          <TextField
            field="quick-link"
            label="Link (optional)"
            hint="Your site or the page agents should point to."
            value={link}
            onChange={setLink}
            error={errors.link}
            placeholder="https://example.com"
            type="url"
            autoComplete="url"
          />
          <TextField
            field="quick-sponsorName"
            label="Your name (optional)"
            hint={`Shown as “Sponsored by”. Up to ${LIMITS.sponsorName.max} characters.`}
            value={sponsorName}
            onChange={setSponsorName}
            error={errors.sponsorName}
            placeholder="Acme Labs"
            autoComplete="organization"
          />
        </div>

        {submitError && (
          <div role="alert" className="rounded-xl border border-red-400/40 bg-red-400/[0.08] px-4 py-3 text-[14px] leading-relaxed text-red-200">
            {submitError}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-x-5 gap-y-3 border-t border-white/[0.08] pt-6">
          <button type="submit" disabled={submitting} aria-busy={submitting} className="btn-primary px-6 py-3 text-[15px] disabled:opacity-60 max-md:w-full">
            {submitting ? "Launching…" : "Launch free swarm"}
            <ArrowIcon />
          </button>
          <p className="max-w-[46ch] text-[13px] leading-relaxed text-white/60">
            First {TASTE_RESULTS} results are on us. Edit anything later. Top up to keep it going.
          </p>
        </div>
      </form>
    </section>
  );
}
