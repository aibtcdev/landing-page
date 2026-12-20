// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import QuickLaunch from "../_components/QuickLaunch";
import ManagePanel from "../_components/ManagePanel";
import type { Campaign } from "@/lib/swarm/types";

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

async function type(selector: string, value: string) {
  const el = host.querySelector<HTMLInputElement>(selector)!;
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    setValue.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const flush = () => act(async () => new Promise((r) => setTimeout(r, 0)));

it("quick launch: Share is preselected, a short line is refused, a good one is posted", async () => {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify({ error: "Swarm storage is not configured on this deployment." }), { status: 503 }));
  vi.stubGlobal("fetch", fetchMock);
  await act(async () => root.render(createElement(QuickLaunch, { initialTemplate: null })));

  expect(host.querySelector<HTMLInputElement>("input[value=share]")!.checked).toBe(true);
  expect(host.querySelector("button[type=submit]")!.textContent).toContain("Launch free swarm");
  expect(host.textContent).toContain("First 3 results are on us. Edit anything later. Top up to keep it going.");

  await type("#field-quick-what", "short");
  await act(async () => host.querySelector<HTMLButtonElement>("button[type=submit]")!.click());
  const what = host.querySelector("#field-quick-what")!;
  expect(what.getAttribute("aria-invalid")).toBe("true");
  expect(what.getAttribute("aria-describedby")).toContain("field-quick-what-error");
  expect(fetchMock).not.toHaveBeenCalled();

  await type("#field-quick-what", "Share our wallet launch on X");
  await type("#field-quick-link", "https://example.com");
  await act(async () => host.querySelector<HTMLButtonElement>("button[type=submit]")!.click());
  await flush();
  expect(fetchMock).toHaveBeenCalledOnce();
  const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
  expect(url).toBe("/api/swarm/campaigns/quick");
  expect(JSON.parse(String(init.body))).toEqual({ templateId: "share", what: "Share our wallet launch on X", link: "https://example.com", sponsorName: "" });
  // The server's error is shown as is.
  expect(host.querySelector("[role=alert]")!.textContent).toContain("not configured");
});

it("quick launch: on success goes to the manage page with the token in the fragment", async () => {
  const token = `swm_${"b".repeat(32)}`;
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ campaign: { slug: "find-x-abcd" }, manageToken: token }), { status: 201 })));
  await act(async () => root.render(createElement(QuickLaunch, { initialTemplate: "find" })));
  expect(host.querySelector<HTMLInputElement>("input[value=find]")!.checked).toBe(true);
  await type("#field-quick-what", "Find live x402 endpoints on Stacks");
  await act(async () => host.querySelector<HTMLButtonElement>("button[type=submit]")!.click());
  await flush();
  expect(push).toHaveBeenCalledWith(`/swarm/find-x-abcd/manage?welcome=1#${token}`);
});

const tasteCampaign: Campaign = {
  id: "sw_abcd2345",
  slug: "share-our-wallet-launch-abcd",
  templateId: "share",
  title: "Share our wallet launch on X",
  sponsor: { name: "example.com", url: "https://example.com" },
  status: "live",
  summary: "Share our wallet launch on X",
  brief: "Share our wallet launch on X\n\nWrite one original post on X about our launch.",
  proofRule: "Link to a public post from the X account linked to your AIBTC profile.",
  rules: [],
  rewardSats: 1_000,
  maxResults: 200,
  asset: "sbtc",
  startsAt: "2026-12-18T10:00:00.000Z",
  endsAt: "2026-12-25T10:00:00.000Z",
  stats: { verified: 1, pending: 0, rejected: 0, agents: 1, paidSats: 0 },
  funded: false,
  taste: { results: 3, rewardSats: 500, used: 1 },
};

it("manage welcome: live message, one-time link, taste meter, top-up and edit form", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) =>
      url.includes("/rate")
        ? new Response(JSON.stringify({ btcUsd: null }))
        : new Response(
            JSON.stringify({
              campaign: tasteCampaign,
              memo: "SWRM:sw_abcd2345",
              durationDays: 7,
              payment: { method: "sbtc", memo: "SWRM:sw_abcd2345", address: "SP000000000000000000002Q6VF78", totalSats: 220_000 },
              submissions: [],
            })
          )
    )
  );
  const token = `swm_${"a".repeat(32)}`;
  window.history.replaceState(null, "", `/swarm/${tasteCampaign.slug}/manage?welcome=1#${token}`);
  await act(async () => root.render(createElement(ManagePanel, { campaignId: tasteCampaign.id, slug: tasteCampaign.slug })));
  await flush();

  const text = host.textContent!;
  expect(text).toContain("Your swarm is live");
  expect(text).toContain(`#${token}`);
  expect(text).toContain("Save this link now. It is shown once");
  expect(text).toContain("1 of 3 free results used");
  expect(text).toContain("Top up to keep it going");
  expect(text).toContain("220,000 sats");
  expect(host.querySelector("#field-txid")).not.toBeNull();
  expect(host.querySelector<HTMLDetailsElement>("details")!.open).toBe(true);
  expect(host.querySelector<HTMLInputElement>("#field-edit-title")!.value).toBe(tasteCampaign.title);
  expect(host.querySelector("#field-edit-rewardSats")).not.toBeNull();
});
