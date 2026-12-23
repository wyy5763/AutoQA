import test from "node:test";
import assert from "node:assert/strict";
import {
  absUrl,
  flattenFeatures,
  isCollectibleLink,
  normalizeCollectedUrl,
  normalizeFeatures,
  normalizeLabel,
  normalizeRoute,
  sameOrigin,
  uniqueRequests
} from "../src/explorer/core.js";
import type { PageBaseline } from "../src/explorer/types.js";

test("URL and label helpers normalize baseline identifiers", () => {
  assert.equal(normalizeLabel(" 功能·特性 A "), "功能特性a");
  assert.equal(absUrl("/about.html", "https://demo.test/index.html"), "https://demo.test/about.html");
  assert.equal(absUrl("javascript:void(0)", "https://demo.test/"), "javascript:void(0)");
  assert.equal(absUrl("", "https://demo.test/"), null);
  assert.equal(normalizeRoute("https://demo.test/index.html#/users?page=2"), "/users?page=2");
  assert.equal(normalizeRoute("https://demo.test/a.html?x=1#"), "/a.html?x=1");
  assert.equal(
    normalizeCollectedUrl("https://demo.test/a.html?x=1#top"),
    "https://demo.test/a.html?x=1#top"
  );
  assert.equal(normalizeCollectedUrl("not a url"), "not a url");
  assert.equal(sameOrigin("https://demo.test/a", "https://demo.test/b"), true);
  assert.equal(sameOrigin("https://demo.test/a", "https://other.test/b"), false);
});

test("isCollectibleLink filters assets, destructive routes and optional cross-origin links", () => {
  const current = "https://demo.test/index.html";
  assert.equal(isCollectibleLink("/about.html", current, { sameOriginOnly: true }), true);
  assert.equal(isCollectibleLink("/login", current, { sameOriginOnly: true }), true);
  assert.equal(isCollectibleLink("https://other.test/page", current, { sameOriginOnly: true }), false);
  assert.equal(isCollectibleLink("https://other.test/page", current, { sameOriginOnly: false }), true);
  assert.equal(isCollectibleLink("/logout", current), false);
  assert.equal(isCollectibleLink("/index.html?action=delete", current), false);
  assert.equal(isCollectibleLink("/index.html?mode=download", current), false);
  assert.equal(isCollectibleLink("/report.pdf", current), false);
  assert.equal(isCollectibleLink("/static/logo.png", current), false);
  assert.equal(isCollectibleLink("mailto:qa@example.test", current), false);
  assert.equal(isCollectibleLink("javascript:void(0)", current), false);
});

test("normalizeFeatures sanitizes and orders DOM features", () => {
  const features = normalizeFeatures([
    { label: " 搜索 ", type: "button", context: "unknown", href: "", selector: "button#search", disabled: true },
    { label: "搜索", type: "button", context: "unknown", href: "", selector: "button#dup", disabled: false },
    { label: "", type: "button" },
    { label: "忽略", type: "api" },
    { label: "未知", type: "unknown" },
    { label: "首页", type: "menu", context: "menu", href: "https://demo.test/", selector: "nav a", disabled: false }
  ]);
  assert.equal(features.length, 2);
  assert.equal(features[0]?.type, "menu");
  assert.equal(features[1]?.label, "搜索");
  assert.equal(features[1]?.context, "main");
  assert.equal(features[1]?.disabled, true);
  assert.equal(features[1]?.selector, "button#search");
});

test("uniqueRequests deduplicates by method and path and counts occurrences", () => {
  const apis = uniqueRequests([
    { method: "GET", url: "https://demo.test/api/a", path: "/api/a", status: null },
    { method: "GET", url: "https://demo.test/api/a", path: "/api/a", status: 200 },
    { method: "GET", url: "https://demo.test/api/a", path: "/api/a", status: 500 },
    { method: "post", url: "https://demo.test/api/b", path: "/api/b", status: 201 },
    { method: "GET", url: "", path: "/invalid" }
  ]);
  assert.equal(apis.length, 2);
  assert.deepEqual(apis[0], {
    method: "GET",
    url: "https://demo.test/api/a",
    path: "/api/a",
    status: 500,
    count: 3
  });
  assert.equal(apis[1]?.method, "POST");
  assert.equal(apis[1]?.count, 1);
});

test("flattenFeatures deduplicates, assigns PF ids and stable feature keys", () => {
  const pages: PageBaseline[] = [
    {
      url: "https://demo.test/index.html",
      route: "/index.html",
      title: "首页",
      features: [
        { label: "搜索", type: "button", context: "main", href: "", selector: "button#search", disabled: false },
        { label: "首页", type: "menu", context: "menu", href: "https://demo.test/", selector: "nav a", disabled: false }
      ],
      apiEndpoints: [{ method: "GET", url: "https://demo.test/api/nav", path: "/api/nav", status: null }],
      links: [],
      errors: []
    },
    {
      url: "https://demo.test/about.html",
      route: "/about.html",
      title: "关于",
      features: [
        { label: "搜索", type: "button", context: "main", href: "", selector: "button#search", disabled: false }
      ],
      apiEndpoints: [],
      links: [],
      errors: []
    }
  ];
  const flattened = flattenFeatures(pages);
  assert.equal(flattened.length, 4);
  assert.deepEqual(
    flattened.map((feature) => feature.id),
    ["PF-001", "PF-002", "PF-003", "PF-004"]
  );
  assert.ok(flattened.every((feature) => /^[0-9a-f]{8}$/.test(feature.featureKey)));
  assert.ok(flattened.every((feature) => feature.source === "page-baseline"));
  assert.equal(flattened[0]?.route, "/about.html");
  const api = flattened.find((feature) => feature.type === "api");
  assert.equal(api?.label, "GET /api/nav");
  assert.equal(api?.selector, "request:GET /api/nav");
  assert.equal(api?.route, "/index.html");

  const again = flattenFeatures(pages);
  assert.deepEqual(
    flattened.map((feature) => feature.featureKey),
    again.map((feature) => feature.featureKey)
  );
});
