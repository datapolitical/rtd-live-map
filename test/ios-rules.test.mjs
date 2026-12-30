import assert from "node:assert/strict";
import test from "node:test";
import { hubsFromMap, rules, runWeb } from "../scripts/ios-rules.mjs";

// shared/fixtures/rules.json holds example inputs and the answers the website's rules give. This runs every example on the web
// modules; ios/RTDLiveMapTests/RulesTests.swift runs the same file on the app's Swift, so the two cannot drift apart unseen.
// A web rule that changed on purpose: node scripts/ios-rules.mjs --update, then make the Swift agree.
const file = rules();

for (const [section, cases] of Object.entries(file.sections)) {
  for (const { name, input, expect } of cases) {
    test(`${section}: ${name}`, async () => {
      const originalError = console.error;
      console.error = () => {};
      try {
        assert.deepEqual(await runWeb(section, input), expect);
      } finally {
        console.error = originalError;
      }
    });
  }
}

test("the station catchments in the shared examples are the ones the map draws", () => {
  assert.deepEqual(file.hubs, hubsFromMap());
});

test("every rule the iPhone app shares with the page has examples", () => {
  const needed = ["stopSearch", "find", "stopDepartures", "stationDepartures", "minutesText", "minutesLabel", "choosePlaces", "arrivalFor", "pickBubbles", "delay", "delayColours", "atStation", "boxClock", "saved", "recovery", "badgeSlide", "stackOrder"];
  for (const section of needed) assert.ok(file.sections[section]?.length > 0, `no examples for ${section}`);
});
