import test from "node:test";
import assert from "node:assert/strict";
import { NetworkCollector } from "../src/network/collector.js";
import { ConsoleCollector } from "../src/console/collector.js";
import { EventBus } from "../src/events/event-bus.js";
import { InspectorSession } from "../src/events/inspector.js";
import type { EventContext, RawCdpEvent, TestEvent } from "../src/events/types.js";
import type { EgoPageAdapter } from "../src/ego/contracts.js";
import { createRedactor } from "../src/secrets/redact.js";

function makeClock(nowIso = "2026-01-02T03:04:05.000Z"): { now: () => Date; nextId: () => string } {
  let sequence = 0;
  return {
    now: () => new Date(nowIso),
    nextId: () => `evt-${++sequence}`
  };
}

const context: EventContext = {
  runId: "run-1",
  caseId: "CASE-1",
  stepId: "S1",
  pageLabel: "p1"
};

test("network collector normalizes request, response, failure and cancellation events", () => {
  const collector = new NetworkCollector(makeClock());
  const raw: RawCdpEvent[] = [
    {
      method: "Network.requestWillBeSent",
      params: {
        requestId: "r1",
        type: "Fetch",
        timestamp: 10,
        wallTime: 1700000000,
        request: { url: "http://fixture/api/ok", method: "GET" }
      }
    },
    {
      method: "Network.responseReceived",
      params: {
        requestId: "r1",
        type: "Fetch",
        timestamp: 10.05,
        response: { url: "http://fixture/api/ok", status: 200, mimeType: "application/json" }
      }
    },
    { method: "Network.loadingFinished", params: { requestId: "r1", timestamp: 10.06 } },
    {
      method: "Network.requestWillBeSent",
      params: {
        requestId: "r2",
        type: "XHR",
        timestamp: 20,
        wallTime: 1700000001,
        request: { url: "http://fixture/api/fail", method: "POST" }
      }
    },
    {
      method: "Network.responseReceived",
      params: {
        requestId: "r2",
        type: "XHR",
        timestamp: 20.12,
        response: { url: "http://fixture/api/fail", status: 500, mimeType: "text/plain" }
      }
    },
    {
      method: "Network.requestWillBeSent",
      params: {
        requestId: "r3",
        type: "Fetch",
        timestamp: 30,
        wallTime: 1700000002,
        request: { url: "http://127.0.0.1:1/refused", method: "GET" }
      }
    },
    {
      method: "Network.loadingFailed",
      params: {
        requestId: "r3",
        type: "Fetch",
        timestamp: 30.2,
        errorText: "net::ERR_CONNECTION_REFUSED"
      }
    },
    {
      method: "Network.loadingFailed",
      params: {
        requestId: "r4",
        type: "Script",
        timestamp: 31,
        errorText: "net::ERR_ABORTED",
        canceled: true
      }
    },
    { method: "Network.dataReceived", params: { requestId: "r1" } },
    { method: "Runtime.consoleAPICalled", params: { type: "error" } }
  ];
  const events = raw.flatMap((event) => collector.handle(event, context));
  assert.equal(events.length, 7);
  const request1 = events[0]!;
  const response1 = events[1]!;
  const request2 = events[2]!;
  const response2 = events[3]!;
  const request3 = events[4]!;
  const failed3 = events[5]!;
  const canceled4 = events[6]!;
  assert.equal(request1.type, "network.request");
  assert.equal(request1.method, "GET");
  assert.equal(request1.url, "http://fixture/api/ok");
  assert.equal(request1.resourceType, "Fetch");
  assert.equal(request1.stepId, "S1");
  assert.equal(request1.runId, "run-1");
  assert.equal(request1.timestamp, new Date(1700000000000).toISOString());
  assert.deepEqual(request1.metadata, { requestId: "r1", pageLabel: "p1" });

  assert.equal(response1.type, "network.response");
  assert.equal(response1.status, 200);
  assert.equal(response1.durationMs, 50);
  assert.equal(response1.method, "GET");
  assert.equal(response1.timestamp, new Date(1700000000050).toISOString());
  assert.equal(response1.metadata?.mimeType, "application/json");

  assert.equal(request2.method, "POST");
  assert.equal(request2.resourceType, "XHR");
  assert.equal(response2.status, 500);
  assert.equal(response2.method, "POST");
  assert.equal(response2.durationMs, 120);

  assert.equal(failed3.type, "network.failed");
  assert.equal(failed3.url, "http://127.0.0.1:1/refused");
  assert.equal(failed3.message, "net::ERR_CONNECTION_REFUSED");
  assert.equal(failed3.durationMs, 200);
  assert.equal(failed3.timestamp, new Date(1700000002200).toISOString());
  assert.equal(failed3.metadata?.canceled, undefined);
  assert.equal(request3.url, "http://127.0.0.1:1/refused");

  assert.equal(canceled4.type, "network.failed");
  assert.equal(canceled4.message, "net::ERR_ABORTED");
  assert.equal(canceled4.metadata?.canceled, true);
});

test("network collector isolates identical requestIds across pages", () => {
  const collector = new NetworkCollector(makeClock());
  const page1: EventContext = { runId: "run-1", caseId: "CASE-1", stepId: "S1", pageLabel: "p1" };
  const page2: EventContext = { runId: "run-1", caseId: "CASE-1", stepId: "S2", pageLabel: "p2" };
  const raw: Array<{ event: RawCdpEvent; context: EventContext }> = [
    {
      context: page1,
      event: {
        method: "Network.requestWillBeSent",
        params: {
          requestId: "1",
          type: "Fetch",
          timestamp: 10,
          wallTime: 1700000000,
          request: { url: "http://fixture/p1/slow", method: "GET" }
        }
      }
    },
    {
      context: page2,
      event: {
        method: "Network.requestWillBeSent",
        params: {
          requestId: "1",
          type: "XHR",
          timestamp: 20,
          wallTime: 1700000001,
          request: { url: "http://fixture/p2/fast", method: "POST" }
        }
      }
    },
    {
      context: page2,
      event: {
        method: "Network.responseReceived",
        params: {
          requestId: "1",
          type: "XHR",
          timestamp: 20.12,
          response: { url: "http://fixture/p2/fast", status: 201 }
        }
      }
    },
    {
      context: page1,
      event: {
        method: "Network.responseReceived",
        params: {
          requestId: "1",
          type: "Fetch",
          timestamp: 10.05,
          response: { url: "http://fixture/p1/slow", status: 200 }
        }
      }
    },
    {
      context: page1,
      event: {
        method: "Network.requestWillBeSent",
        params: {
          requestId: "2",
          type: "Fetch",
          timestamp: 30,
          wallTime: 1700000002,
          request: { url: "http://fixture/p1/kept", method: "GET" }
        }
      }
    },
    {
      context: page2,
      event: {
        method: "Network.requestWillBeSent",
        params: {
          requestId: "2",
          type: "Fetch",
          timestamp: 30,
          wallTime: 1700000002,
          request: { url: "http://fixture/p2/refused", method: "GET" }
        }
      }
    },
    {
      context: page2,
      event: {
        method: "Network.loadingFailed",
        params: { requestId: "2", type: "Fetch", timestamp: 30.1, errorText: "net::ERR_CONNECTION_REFUSED" }
      }
    },
    {
      context: page1,
      event: {
        method: "Network.responseReceived",
        params: { requestId: "2", type: "Fetch", timestamp: 30.2, response: { url: "http://fixture/p1/kept", status: 200 } }
      }
    }
  ];

  const events = raw.flatMap(({ event, context: eventContext }) => collector.handle(event, eventContext));
  const responseEvents = events.filter((event) => event.type === "network.response");
  const p2Response = responseEvents.find((event) => event.metadata?.pageLabel === "p2");
  const p1Response = responseEvents.find(
    (event) => event.metadata?.pageLabel === "p1" && event.url === "http://fixture/p2/fast"
  );
  assert.equal(p1Response, undefined, "p2 response must not leak into p1");

  assert.equal(responseEvents.length, 3);
  const p1Slow = responseEvents.find((event) => event.url === "http://fixture/p1/slow");
  assert.equal(p1Slow?.status, 200);
  assert.equal(p1Slow?.method, "GET");
  assert.equal(p1Slow?.durationMs, 50);
  assert.equal(p1Slow?.metadata?.pageLabel, "p1");

  assert.equal(p2Response?.url, "http://fixture/p2/fast");
  assert.equal(p2Response?.status, 201);
  assert.equal(p2Response?.method, "POST");
  assert.equal(p2Response?.durationMs, 120);

  const failed = events.find((event) => event.type === "network.failed");
  assert.equal(failed?.url, "http://fixture/p2/refused");
  assert.equal(failed?.message, "net::ERR_CONNECTION_REFUSED");
  assert.equal(failed?.metadata?.pageLabel, "p2");

  const p1Kept = responseEvents.find((event) => event.url === "http://fixture/p1/kept");
  assert.equal(p1Kept?.status, 200);
  assert.equal(p1Kept?.method, "GET");
  assert.equal(p1Kept?.metadata?.pageLabel, "p1");
});

test("console collector maps console levels and uncaught exceptions", () => {
  const collector = new ConsoleCollector(makeClock());
  const raw: RawCdpEvent[] = [
    {
      method: "Runtime.consoleAPICalled",
      params: {
        type: "error",
        timestamp: 1797993181177.104,
        args: [
          { type: "string", value: "probe-error" },
          { type: "object", description: "Object" }
        ],
        stackTrace: { callFrames: [{ url: "http://fixture/app.js", lineNumber: 4, columnNumber: 8 }] }
      }
    },
    {
      method: "Runtime.consoleAPICalled",
      params: { type: "warning", args: [{ type: "string", value: "careful" }] }
    },
    {
      method: "Runtime.consoleAPICalled",
      params: { type: "log", args: [{ type: "string", value: "hello" }, { type: "number", value: 42 }] }
    },
    {
      method: "Runtime.consoleAPICalled",
      params: { type: "info", args: [{ type: "string", value: "info" }] }
    },
    {
      method: "Runtime.consoleAPICalled",
      params: { type: "debug", args: [{ type: "string", value: "debug" }] }
    },
    {
      method: "Runtime.exceptionThrown",
      params: {
        timestamp: 1797993181208.435,
        exceptionDetails: {
          exceptionId: 1,
          text: "Uncaught",
          lineNumber: 7,
          columnNumber: 19,
          url: "http://fixture/events.html",
          exception: { type: "object", subtype: "error", description: "Error: probe-uncaught\n    at ..." }
        }
      }
    },
    { method: "Runtime.executionContextCreated", params: {} }
  ];
  const events = raw.flatMap((event) => collector.handle(event, context));
  assert.equal(events.length, 6);
  const errorEvent = events[0]!;
  const warningEvent = events[1]!;
  const logEvent = events[2]!;
  const infoEvent = events[3]!;
  const debugEvent = events[4]!;
  const pageError = events[5]!;
  assert.equal(errorEvent.type, "console.error");
  assert.equal(errorEvent.message, "probe-error Object");
  assert.equal(errorEvent.url, "http://fixture/app.js");
  assert.equal(errorEvent.timestamp, new Date(1797993181177.104).toISOString());
  assert.equal(errorEvent.metadata?.consoleType, "error");
  assert.equal(errorEvent.metadata?.lineNumber, 4);

  assert.equal(warningEvent.type, "console.warning");
  assert.equal(warningEvent.message, "careful");
  assert.equal(logEvent.type, "console.log");
  assert.equal(logEvent.message, "hello 42");
  assert.equal(infoEvent.type, "console.info");
  assert.equal(debugEvent.type, "console.info");
  assert.equal(pageError.type, "page.error");
  assert.match(pageError.message ?? "", /Error: probe-uncaught/);
  assert.equal(pageError.url, "http://fixture/events.html");
  assert.equal(pageError.metadata?.text, "Uncaught");
});

test("inspector attributes events to a step only inside the step window", async () => {
  const insideTimestamp = Date.parse("2026-01-02T03:04:10.500Z");
  const nearBoundaryTimestamp = Date.parse("2026-01-02T03:04:09.500Z");
  const leftoverTimestamp = Date.parse("2026-01-02T03:03:00.000Z");
  let reads = 0;
  const page: EgoPageAdapter = {
    async goto() {},
    async snapshot() { return ""; },
    async getText() { return ""; },
    async click() {},
    async fill() {},
    async isVisible() { return false; },
    async count() { return 0; },
    async currentUrl() { return ""; },
    async screenshot() {},
    async startMonitoring() {},
    async events() {
      reads += 1;
      if (reads !== 1) return [];
      return [
        {
          method: "Runtime.exceptionThrown",
          params: {
            timestamp: insideTimestamp,
            exceptionDetails: {
              text: "Uncaught",
              exception: { type: "object", subtype: "error", description: "Error: inside step" }
            }
          }
        },
        {
          method: "Runtime.exceptionThrown",
          params: {
            timestamp: nearBoundaryTimestamp,
            exceptionDetails: {
              text: "Uncaught",
              exception: { type: "object", subtype: "error", description: "Error: 500ms before step" }
            }
          }
        },
        {
          method: "Runtime.exceptionThrown",
          params: {
            timestamp: leftoverTimestamp,
            exceptionDetails: {
              text: "Uncaught",
              exception: { type: "object", subtype: "error", description: "Error: leftover from S1" }
            }
          }
        }
      ];
    }
  };
  const inspector = new InspectorSession({
    runId: "run-window",
    caseId: "CASE-WINDOW",
    redact: createRedactor([]),
    now: makeClock().now
  });
  await inspector.attachPage(page, "p1");
  const fresh = await inspector.collect("S2", {
    startedAt: new Date("2026-01-02T03:04:10.000Z"),
    finishedAt: new Date("2026-01-02T03:04:11.000Z")
  });
  assert.equal(fresh.length, 3);
  assert.equal(fresh[0]?.stepId, "S2");
  assert.match(fresh[0]?.message ?? "", /inside step/);
  assert.equal(fresh[1]?.stepId, undefined, "events before the step start must not be attributed");
  assert.match(fresh[1]?.message ?? "", /500ms before step/);
  assert.equal(fresh[2]?.stepId, undefined);
  assert.match(fresh[2]?.message ?? "", /leftover from S1/);
});

test("inspector drains page events once, normalizes and redacts them", async () => {
  const rawEvents: RawCdpEvent[] = [
    {
      method: "Runtime.consoleAPICalled",
      params: { type: "error", args: [{ type: "string", value: "token=secret-token failed" }] }
    },
    {
      method: "Network.requestWillBeSent",
      params: {
        requestId: "r1",
        type: "Fetch",
        timestamp: 10,
        wallTime: 1700000000,
        request: { url: "http://fixture/api?token=secret-token", method: "GET" }
      }
    }
  ];
  let monitoringOptions: unknown;
  let monitoringCalls = 0;
  let eventReads = 0;
  const page: EgoPageAdapter = {
    async goto() {},
    async snapshot() { return ""; },
    async getText() { return ""; },
    async click() {},
    async fill() {},
    async isVisible() { return false; },
    async count() { return 0; },
    async currentUrl() { return ""; },
    async screenshot() {},
    async startMonitoring(options) {
      monitoringCalls += 1;
      monitoringOptions = options;
    },
    async events() {
      eventReads += 1;
      return eventReads === 1 ? rawEvents : [];
    }
  };
  const bus = new EventBus();
  const busEvents: TestEvent[] = [];
  bus.subscribe((event) => busEvents.push(event));
  const emitted: TestEvent[] = [];
  const inspector = new InspectorSession({
    runId: "run-9",
    caseId: "CASE-9",
    redact: createRedactor(["secret-token"]),
    now: makeClock().now,
    bus,
    onEvent: (event) => emitted.push(event)
  });
  await inspector.attachPage(page, "p1");
  await inspector.attachPage(page, "p1");
  assert.equal(monitoringCalls, 1);
  assert.deepEqual(monitoringOptions, { network: true, console: true });

  const fresh = await inspector.collect("S2");
  assert.equal(fresh.length, 2);
  assert.equal(fresh[0]?.type, "console.error");
  assert.equal(fresh[0]?.message, "token=*** failed");
  assert.equal(fresh[0]?.stepId, "S2");
  assert.equal(fresh[0]?.runId, "run-9");
  assert.equal(fresh[1]?.type, "network.request");
  assert.equal(fresh[1]?.url, "http://fixture/api?token=***");
  assert.deepEqual(busEvents, fresh);
  assert.deepEqual(emitted, fresh);
  assert.deepEqual(inspector.events, fresh);

  assert.deepEqual(await inspector.collect("S3"), []);
  assert.equal(eventReads, 2);
  assert.deepEqual((await bus.list()).map((event) => event.id), ["evt-1", "evt-2"]);
});
