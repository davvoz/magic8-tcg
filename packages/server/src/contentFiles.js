/**
 * Reads everything data-driven the server needs from the repository's
 * data/ directory: the game content bundle, the economy files, the
 * ranked settings, the daily challenges (roster and tracks), the house
 * players' decks and the Chaos Wheel. Values
 * are raw JSON here; the modules validate them when the app is composed.
 */
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";

import { readContentDirectory } from "./modules/catalog/index.js";
import { parseJson } from "./kernel/json.js";

/**
 * @param {string} path
 * @returns {Promise<unknown>}
 */
const readJson = (path) => readFile(path, "utf8").then((text) => parseJson(text, { maxDepth: 64 }));

/**
 * Every *.json file of a directory, in file name order (stable across machines).
 * @param {string} directory
 */
async function readJsonDirectory(directory) {
  const names = (await readdir(directory)).filter((name) => name.endsWith(".json")).sort();
  return Promise.all(names.map((name) => readJson(join(directory, name))));
}

/**
 * @param {string} dataDirectory
 * @returns {Promise<Readonly<{ raw: import("@magic8/engine/domain/content/GameContent.js").RawContent, starterOffer: unknown, assets: unknown, market: import("./modules/marketplace/index.js").RawMarketData, ranked: unknown, daily: Readonly<{ roster: unknown, tracks: unknown, aiDecks: unknown }>, house: Readonly<{ decks: unknown, accounts: unknown }>, chaosWheel: unknown }>>}
 *   `daily.aiDecks`: the AI's own decks (data/decks/ai/), which the roster's characters play;
 *   `house`: the house players' decks (data/decks/house/) and who plays which (data/decks/house-decks.json);
 *   `chaosWheel`: the wheel new games spin (data/rules/chaos-wheel.json)
 */
export async function readServerContent(dataDirectory) {
  const economy = join(dataDirectory, "economy");
  const daily = join(dataDirectory, "daily");
  const [raw, starterOffer, assets, rarities, dropTables, pricing, products, ranked, roster, tracks, aiDecks, houseDecks, houseAccounts, chaosWheel] = await Promise.all([
    readContentDirectory(dataDirectory),
    readJson(join(economy, "starter-offer.json")),
    readJson(join(economy, "assets.json")),
    readJson(join(economy, "rarities.json")),
    readJsonDirectory(join(economy, "drop-tables")),
    readJson(join(economy, "pricing.json")),
    readJsonDirectory(join(economy, "products")),
    readJson(join(dataDirectory, "ranked", "ranked.json")),
    readJson(join(daily, "characters.json")),
    readJson(join(daily, "tracks.json")),
    readJsonDirectory(join(dataDirectory, "decks", "ai")),
    readJsonDirectory(join(dataDirectory, "decks", "house")),
    readJson(join(dataDirectory, "decks", "house-decks.json")),
    readJson(join(dataDirectory, "rules", "chaos-wheel.json")),
  ]);
  return Object.freeze({
    raw,
    starterOffer,
    assets,
    market: Object.freeze({ rarities, dropTables, pricing, products }),
    ranked,
    daily: Object.freeze({ roster, tracks, aiDecks }),
    house: Object.freeze({ decks: houseDecks, accounts: houseAccounts }),
    chaosWheel,
  });
}
