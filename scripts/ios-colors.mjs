// Keep the native badge palette in sync with the PWA without a Node build step in Xcode.
import { writeFileSync } from "node:fs";
import { ROUTE_COLOURS } from "../public/routes.mjs";

const colors = Object.fromEntries(Object.entries(ROUTE_COLOURS).map(([id, row]) => [id, row.slice(0, 2)]));
writeFileSync(new URL("../ios/RTDLiveMap/RouteColors.json", import.meta.url), JSON.stringify(colors) + "\n");
