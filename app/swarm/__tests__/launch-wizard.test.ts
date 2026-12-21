// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import LaunchWizard from "../_components/LaunchWizard";

let host: HTMLDivElement;
let root: Root;

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root.render(createElement(LaunchWizard, { initialTemplate: null })));
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const heading = () => host.querySelector("h2")?.textContent;
const submit = () => act(async () => host.querySelector<HTMLButtonElement>("button[type=submit]")!.click());

async function type(selector: string, value: string) {
  const el = host.querySelector<HTMLInputElement>(selector)!;
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    setValue.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

it("walks all five steps, blocking on invalid input", async () => {
  expect(heading()).toBe("Pick a template");
  await submit();
  expect(host.querySelector("[role=alert]")?.textContent).toContain("Fix 1 field");
  expect(heading()).toBe("Pick a template");

  await act(async () => host.querySelector<HTMLInputElement>("input[value=share]")!.click());
  await submit();
  expect(heading()).toBe("Describe the task");
  // Pre-filled from the Share template.
  expect(host.querySelector<HTMLInputElement>("#field-title")!.value).toBe("Share our launch on X");

  // Sponsor name is the one empty field.
  await submit();
  expect(heading()).toBe("Describe the task");
  expect(host.querySelector("#field-sponsorName")!.getAttribute("aria-invalid")).toBe("true");
  await type("#field-sponsorName", "Acme Labs");
  await submit();
  expect(heading()).toBe("Set the reward");
  expect(host.textContent).toContain("200,000");

  await type("#field-maxResults", "0");
  await submit();
  expect(heading()).toBe("Set the reward");
  await type("#field-maxResults", "50");
  expect(host.textContent).toContain("50,000");
  await submit();
  expect(heading()).toBe("Preview the campaign page");
  expect(host.textContent).toContain("Sponsored by Acme Labs");

  await submit();
  expect(heading()).toBe("Choose how to pay");
  expect(host.querySelector<HTMLInputElement>("input[value=stx]")!.disabled).toBe(false);
  expect(host.querySelector<HTMLInputElement>("input[value=usdcx]")!.disabled).toBe(false);
  expect(host.querySelector<HTMLInputElement>("input[value=sbtc]")!.checked).toBe(true);
  expect(host.textContent).toContain("Assigned when you confirm");
  expect(host.textContent).not.toMatch(/SWRM:sw_[a-z0-9]{6}/);
  const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
    const sent = JSON.parse(String(init.body));
    expect(sent.sponsorName).toBe("Acme Labs");
    return new Response(
      JSON.stringify({
        campaign: { id: "sw_test1234", slug: "test-campaign-t123" },
        payment: { method: "sbtc", memo: "SWRM:sw_test1234", address: null },
        manageToken: "swm_x",
        manageUrl: "/swarm/test-campaign-t123/manage#swm_x",
      }),
      { status: 201, headers: { "Content-Type": "application/json" } }
    );
  });
  vi.stubGlobal("fetch", fetchMock);
  await submit();
  expect(fetchMock).toHaveBeenCalledWith("/api/swarm/campaigns", expect.objectContaining({ method: "POST" }));
  const status = host.querySelector("[role=status]")?.textContent ?? "";
  expect(status).toContain("sw_test1234");
  expect(status).toContain("/swarm/test-campaign-t123/manage#swm_x");
  expect(host.textContent).toContain("SWRM:sw_test1234");
});

it("shows the server's error and keeps the form when creation fails", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify({ error: "Swarm storage is not configured on this deployment." }), { status: 503 }))
  );
  // Template card -> straight to the brief with defaults filled in.
  await act(async () => root.render(createElement(LaunchWizard, { key: "share", initialTemplate: "share" })));
  await type("#field-sponsorName", "Acme Labs");
  for (let i = 0; i < 3; i++) await submit();
  expect(heading()).toBe("Choose how to pay");
  await submit();
  expect(host.querySelector("[role=alert]")?.textContent).toContain("not configured");
  expect(host.querySelector("button[type=submit]")).not.toBeNull();
});
