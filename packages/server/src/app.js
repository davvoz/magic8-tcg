/**
 * Composition of the server application from its dependencies. Pure wiring:
 * no environment, no timers — main.js supplies the real adapters, an open,
 * migrated database and the raw content; tests supply fakes and a PGlite
 * database. Composing publishes the content (idempotent) and validates the
 * data-driven offers against it, so a bad data file stops the start.
 */
import { SearchAi } from "@magic8/engine/domain/ai/search/SearchAi.js";
import { buildAiDecks } from "@magic8/engine/domain/content/AiDecks.js";
import { ChaosWheel } from "@magic8/engine/domain/conditions/ChaosWheel.js";
import { createCoreEffectRegistry } from "@magic8/engine/domain/effects/registerCoreEffects.js";
import { ENGINE_VERSION } from "@magic8/engine/version.js";
import { AuditTrail } from "./kernel/audit/AuditTrail.js";
import { GameMode, hexToBytes, packEpochAnnouncement, sha256Hex, utf8 } from "@magic8/protocol";
import { SecretBox } from "./kernel/crypto/SecretBox.js";
import { unitOfWorkOf } from "./kernel/unitOfWork.js";
import { PgAuditStore } from "./platform/audit/PgAuditStore.js";
import { HttpApp } from "./platform/http/HttpApp.js";
import { RateLimiter } from "./platform/http/RateLimiter.js";
import { Router } from "./platform/http/Router.js";
import { CatalogService, PgContentRepository, registerCatalogRoutes } from "./modules/catalog/index.js";
import { InventoryService, PgInventoryRepository, registerCollectionRoutes } from "./modules/collection/index.js";
import { DeckService, PgDeckRepository, registerDeckRoutes, validateHouseDecks } from "./modules/decks/index.js";
import { EconomyService, formatAmount, parseAmount, validateAssets } from "./modules/economy/index.js";
import { ChainBroadcaster, ChainOutbox, ChainTracker, GrantPublisher, ManifestWatcher, PUBLICATION_READER_METHODS, PgChainRepository, PgOutboxRepository, RcMonitor, TRANSACTION_PROVIDER_METHODS } from "./modules/chain/index.js";
import { DEFAULT_MARKETPLACE_POLICY, FulfilmentService, MarketplaceService, PackEpochService, PaymentSettlement, PgMarketplaceRepository, buildMarketCatalog, registerMarketplaceRoutes } from "./modules/marketplace/index.js";
import { PAYMENT_PROVIDER_METHODS, PaymentService, PgPaymentRepository, RefundWatcher } from "./modules/payments/index.js";
import { AdminService, Monitor, PgOperationsReadModel, registerAdminRoutes, registerMonitoringRoutes } from "./modules/admin/index.js";
import { GameService, PgGameRepository, registerGameMessages, registerGameRoutes } from "./modules/gameplay/index.js";
import { MatchmakingService, PgMatchmakingRepository, registerQueueMessages } from "./modules/matchmaking/index.js";
import { LobbyService, registerLobbyMessages } from "./modules/lobby/index.js";
import { AutoService, PgAutoRepository, registerAutoMessages, registerAutoRoutes } from "./modules/auto/index.js";
import { PgRankingRepository, PgSeasonRepository, RankingService, SeasonCalendar, registerRankingRoutes, registerSeasonRoutes, validateRankedSettings } from "./modules/ranking/index.js";
import { PgPracticeRepository, PracticeService, registerPracticeRoutes } from "./modules/practice/index.js";
import { JackpotService, PgJackpotRepository, PrizePayoutWatcher, registerJackpotRoutes, validatePrizePools } from "./modules/jackpot/index.js";
import { ENTRY_KINDS, EntryService, PgEntryRepository, registerEntryRoutes } from "./modules/entries/index.js";
import { PgTradeRepository, TradeService, registerTradeRoutes } from "./modules/trading/index.js";
import { BoardRelay, PgSalesRepository, SaleSettlement, SalesService, registerSalesRoutes } from "./modules/sales/index.js";
import { NotificationKind, NotificationRelay, NotificationService, PgNotificationRepository, countCards, registerNotificationRoutes } from "./modules/notifications/index.js";
import { AvatarProxy, PingService, registerPingRoutes } from "./modules/pings/index.js";
import { DAILY_TIME_POLICY, DailyChallengeService, DailyRewarder, DailySchedule, PgDailyRepository, registerDailyRoutes, validateDailyRoster, validateDailyTracks } from "./modules/daily/index.js";
import { MaintenanceService, PgMaintenanceRepository, registerMaintenanceRoutes } from "./modules/maintenance/index.js";
import { MessageRouter } from "./platform/realtime/MessageRouter.js";
import { WebSocketGateway } from "./platform/realtime/WebSocketGateway.js";
import { presenceHandler, registerSessionMessages } from "./realtimeSession.js";
import { ConnectionHub } from "./platform/realtime/ConnectionHub.js";
import { assertImplements } from "./kernel/contracts.js";
import { AuthService, GoogleSignIn, PgChallengeRepository, PgGoogleIdentityRepository, PgSessionRepository, PgUserRepository, SessionKeyAuditor, identityPolicy, googleReauthentication, registerGoogleRoutes, registerIdentityRoutes } from "./modules/identity/index.js";
import { CustodialSigner, KeyCustody, PgCustodyRepository, WalletExport, registerCustodyRoutes } from "./modules/custody/index.js";
import { StarterService, registerStarterRoutes, validateStarterOffer } from "./modules/onboarding/index.js";

/**
 * @param {{
 *   config: ReturnType<typeof import("./config.js").loadConfig>,
 *   clock: import("./kernel/time.js").Clock,
 *   random: import("./kernel/random.js").SecureRandom,
 *   logger: import("./kernel/logger.js").Logger,
 *   wallets: ReadonlyMap<string, import("./modules/identity/application/ports.js").WalletProvider>,
 *   paymentProviders: ReadonlyMap<string, import("./modules/payments/application/ports.js").PaymentProvider>,
 *   defaultNetwork: string,
 *   database: import("./platform/db/Database.js").Database,
 *   content: Awaited<ReturnType<typeof import("./contentFiles.js").readServerContent>>,
 *   staticFiles?: import("./platform/http/HttpApp.js").StaticHandler | null,
 *   identityPolicyOverrides?: Parameters<typeof identityPolicy>[0],
 *   marketplacePolicy?: Partial<typeof DEFAULT_MARKETPLACE_POLICY>,
 *   salesPolicy?: Partial<typeof import("./modules/sales/index.js").DEFAULT_SALES_POLICY>,
 *   timePolicy?: Partial<import("./modules/gameplay/domain/TurnClock.js").TimePolicy>,
 *   lobbyPolicy?: Partial<typeof import("./modules/lobby/index.js").DEFAULT_LOBBY_POLICY>,
 *   publishing?: { transactions: import("./modules/chain/application/ports.js").TransactionProvider, reader: import("./modules/chain/application/ports.js").PublicationReader } | null,
 *   alarmPolicy?: Partial<typeof import("./modules/admin/index.js").DEFAULT_ALARM_POLICY>,
 *   chainPolicies?: { broadcast?: object, tracker?: object, rc?: object },
 *   ackSigner?: import("./modules/gameplay/application/ports.js").AckSigner | null,
 *   verifyMoveSignature?: (message: string, signature: string, sessionKey: string) => boolean,
 *   version?: string | null,
 *   pingWall?: import("./modules/pings/application/PingService.js").PingWallReader | null,
 *   pingImages?: import("./modules/pings/application/PingService.js").ImageHost | null,
 *   pingAvatars?: import("./modules/pings/application/AvatarProxy.js").AvatarSource | null,
 *   keyrings?: ReadonlyMap<string, import("./modules/custody/application/ports.js").SigningKeyring>,
 *   googleSignIn?: { oauth: import("./modules/identity/application/ports.js").GoogleOAuth, accounts: import("./modules/identity/application/ports.js").AccountFactory, clientId: string } | null,
 * }} deps `verifyMoveSignature` (P-256) is needed for games in protocol v2; `version`: the product's (root package.json);
 *   `pingWall`: cur8.fun's Pings walls, for sharing games there (none: not offered); `pingImages`: where the pictures of shared games go (none: pings without one);
 *   `pingAvatars`: players' profile pictures, for those pictures (none: initials); `keyrings`: what each chain's keys look like, for the
 *   accounts the server keeps, and what signs for them; `googleSignIn`: Google's OAuth and join.cur8's account creation (none: signing in with Google is not offered)
 */
export async function createServerApp(deps) {
  const { config, clock, random, logger, wallets, paymentProviders, defaultNetwork, database, content } = deps;
  const { staticFiles, publishing, ackSigner, verifyMoveSignature, version, pingWall, pingImages, pingAvatars, keyrings, googleSignIn } = optionalAdapters(deps);
  const { identityPolicyOverrides, marketplacePolicy, salesPolicy, timePolicy, chainPolicies, alarmPolicy, lobbyPolicy } = policiesOf(deps);
  const unitOfWork = unitOfWorkOf(database);
  const audit = new AuditTrail({ store: new PgAuditStore(database), clock });

  const users = new PgUserRepository(database);
  const challenges = new PgChallengeRepository(database);
  const sessions = new PgSessionRepository(database);
  const auth = new AuthService({ wallets, defaultNetwork, users, challenges, sessions, audit, clock, random, policy: identityPolicy(identityPolicyOverrides), unitOfWork });
  const keyAuditor = new SessionKeyAuditor({ wallets, users, sessions, audit, clock, unitOfWork });

  const catalog = new CatalogService({ repository: new PgContentRepository(database) });
  const published = await catalog.publish({ raw: content.raw, effects: createCoreEffectRegistry(), engineVersion: ENGINE_VERSION });
  const offer = validateStarterOffer(content.starterOffer, published.content);
  if (!offer.ok) {
    throw new Error(`starter offer is invalid: ${offer.error.message}`);
  }
  const currentContent = () => catalog.current().content;
  const inventory = new InventoryService({ repository: new PgInventoryRepository(database), isKnownCard: (id) => currentContent().catalog.has(id), random, clock, unitOfWork });
  const decks = new DeckService({
    repository: new PgDeckRepository(database),
    ownedCards: (userId) => inventory.activeCounts(userId),
    houseDecks: houseDecksOf({ raw: content.house, gameContent: published.content, users, network: defaultNetwork }),
    content: currentContent,
    random,
    clock,
    unitOfWork,
  });

  for (const provider of paymentProviders.values()) {
    assertImplements(provider, PAYMENT_PROVIDER_METHODS, "PaymentProvider");
  }
  const assets = validateAssets(content.assets, (network) => paymentProviders.get(network)?.supportedAssets() ?? []);
  if (!assets.ok) {
    throw new Error(`accepted assets are invalid: ${assets.error.message}`);
  }
  const market = buildMarketCatalog(content.market, published.content, assets.value, { entryKinds: ENTRY_KINDS });
  if (!market.ok) {
    throw new Error(`marketplace data is invalid: ${market.error.message}`);
  }
  const economy = new EconomyService({ assets: assets.value });
  const secrets = new SecretBox({ keys: new Map([...config.dataKeys].map(([id, hex]) => [id, hexToBytes(hex)])), currentKeyId: config.dataKeyId, random });
  // The accounts the server keeps for players who sign in with Google (docs/tcg/29-google.md).
  const custodyRepository = new PgCustodyRepository(database);
  const custody = new KeyCustody({ repository: custodyRepository, keyrings, secrets, clock });
  const google = buildGoogleSignIn({ adapters: googleSignIn, database, users, custody, auth, wallet: wallets.get(defaultNetwork), secrets, clock, random, audit, unitOfWork, logger, publicOrigin: config.publicOrigin });
  const marketRepository = new PgMarketplaceRepository(database);
  const hub = new ConnectionHub({ logger });
  const publish = (channel, payload) => database.query("SELECT pg_notify($1, $2)", [channel, payload]);
  const listen = (channel, onPayload, options) => database.listen(channel, onPayload, options);
  // An announced maintenance closes new payments and games (the gate of the shop, the sales and the queue).
  const maintenance = new MaintenanceService({ repository: new PgMaintenanceRepository(database), publish, listen, hub, audit, clock, unitOfWork, logger });
  const policy = { ...DEFAULT_MARKETPLACE_POLICY, ...marketplacePolicy };

  const receiverFor = (network) => {
    const account = /** @type {Record<string, string>} */ (config.shopAccounts)[network];
    if (account === undefined) {
      throw new Error(`no shop account configured for ${network}`);
    }
    return account;
  };
  const paymentRepository = new PgPaymentRepository(database);
  const payments = new PaymentService({ repository: paymentRepository, random, clock, unitOfWork });
  const refunds = new RefundWatcher({ repository: paymentRepository, providers: paymentProviders, senderFor: receiverFor, audit, clock, logger });
  const outbox = new ChainOutbox({ repository: new PgOutboxRepository(database), clock });
  // What the game gives away goes on chain like what it sells: the starter deck and the daily challenges' packs.
  const grants = new GrantPublisher({ outbox, network: defaultNetwork, accountsOf: (ids) => users.accountsOf(ids) });
  const starters = new StarterService({ offer: offer.value, inventory, decks, audit, unitOfWork, grants });
  // What a player should hear about is written with the change; each process pushes it to the players connected to it.
  const notifications = new NotificationService({ repository: new PgNotificationRepository(database), clock, unitOfWork });
  const epochs = new PackEpochService({ repository: marketRepository, secrets, random, clock, unitOfWork, maxAgeMs: policy.epochMaxAgeMs, firstEpochId: config.firstEpochId, publisher: { publishEpoch: (payload) => outbox.enqueueEpoch({ network: defaultNetwork, payload }) } });
  const rootAccount = /** @type {Record<string, string>} */ (config.rootAccounts)[defaultNetwork];
  const chain = publishing === null ? null : buildPublishing({ publishing, rootAccount, database, clock, random, unitOfWork, logger, policies: chainPolicies, ackKey: ackSigner?.publicKey ?? null });
  const chainRepository = new PgChainRepository(database);
  // With publishing on, a pack is sold only once its epoch's commitment is on chain (T12).
  const commitmentAnchored = chain === null ? null : async (epoch) => ANCHORED.has(await chainRepository.payloadStatus(sha256Hex(utf8(packEpochAnnouncement(epoch.id, epoch.commit))))) ;
  const marketplace = new MarketplaceService({ catalog: market.value, economy, repository: marketRepository, epochs, receiverFor, audit, clock, random, unitOfWork, policy, describeFulfilment: (order) => fulfilment.describe(order), commitmentAnchored, gate: maintenance });
  await marketplace.syncProducts();
  const gameRepository = new PgGameRepository(database);
  // The Chaos Wheel new games spin before they begin (docs/tcg/30-ruota-del-chaos.md).
  const wheel = chaosWheelOf(content.chaosWheel);
  const gameEffects = createCoreEffectRegistry();
  // A seat the server plays (a daily challenge's character) is the search AI at the profile's level and style.
  const createAi = (profile, gameContent) => new SearchAi({ rules: gameContent.gameRules, catalog: gameContent.catalog, effects: gameEffects, level: profile.level, style: profile.style, salt: profile.salt });
  const games = new GameService({ repository: gameRepository, currentContent: () => catalog.current(), contentVersion: (hash) => catalog.version(hash), effects: gameEffects, secrets, notifier: hub, clock, random, unitOfWork, audit, logger, network: defaultNetwork, results: outbox, timePolicy, ackSigner, gameProtocol: config.gameProtocol, signatures: moveSignatures(wallets.get(defaultNetwork), verifyMoveSignature), createAi, timePolicies: { [GameMode.DAILY]: DAILY_TIME_POLICY }, wheel });
  const trading = new TradeService({ repository: new PgTradeRepository(database), inventory, findUser: (network, account) => users.findByAccount(network, account), isKnownCard: (id) => currentContent().catalog.has(id), outbox, notifier: hub, notifications, audit, clock, random, unitOfWork, logger, network: defaultNetwork });
  // Sales between players: paid straight to the seller, watched with the shop's payment providers.
  const salesRepository = new PgSalesRepository(database);
  const sales = new SalesService({ repository: salesRepository, inventory, assets: () => economy.acceptedAssets(), providers: paymentProviders, publish, notifications, audit, clock, random, unitOfWork, logger, policy: salesPolicy, gate: maintenance });
  const saleSettlement = new SaleSettlement({ repository: salesRepository, sales, inventory, providers: paymentProviders, outbox, notifications, audit, clock, unitOfWork, logger });
  const rankedSettings = validateRankedSettings(content.ranked);
  if (!rankedSettings.ok) {
    throw new Error(`ranked settings are invalid: ${rankedSettings.error.message}`);
  }
  // The seasons live in the database (the data file's are the first calendar); operators change them from the admin page.
  const { seasons, pools } = await buildSeasons({ initial: rankedSettings.value, database, publish, listen, audit, clock, unitOfWork, logger });
  // Practice games against the AI, played in the browser: counted toward ranked play once the server has played them again.
  const practice = new PracticeService({ repository: new PgPracticeRepository(database), currentContent, effects: createCoreEffectRegistry(), clock, logger, wheel });
  const ranking = new RankingService({ repository: new PgRankingRepository(database), settings: seasons.settings, games, practice, clock, unitOfWork, logger, notifications });
  games.onGameFinished((summary) => ranking.record(summary).then(() => undefined));
  // Ranked entries: bought in the shop (paid to the bank, so they feed the jackpot), taken by each ranked game of a season with an entry fee.
  const entries = new EntryService({ repository: new PgEntryRepository(database), fees: { feeOf: (mode) => ranking.entryFeeOf(mode) }, clock, unitOfWork, logger, kinds: ENTRY_KINDS });
  games.onGameAborted(async (summary) => {
    await entries.refundGame(summary.gameId);
  });
  const fulfilment = new FulfilmentService({ orders: marketRepository, catalog: market.value, inventory, decks, epochs, payments, outbox, entries, notifications, audit, clock, unitOfWork, logger });
  // A season's jackpot: a share of the bank (the shop account, where every pack sale lands), split among its first places.
  const { jackpot, prizePayouts } = buildJackpot({ settings: seasons.settings, pools, wallets, paymentProviders, bankFor: receiverFor, cursors: paymentRepository, ranking, notifications, database, audit, clock, unitOfWork, logger });
  const matchmaking = new MatchmakingService({ repository: new PgMatchmakingRepository(database), decks, games, notifier: hub, clock, random, unitOfWork, logger, ranking, entries, gate: maintenance });
  // Who is online, and challenges between them (a game without the queue).
  const lobby = new LobbyService({
    hub,
    accountsOf: (ids) => users.accountsOf(ids),
    findUser: (account) => users.findByAccount(defaultNetwork, account),
    matchmaking,
    decks,
    games,
    ranking,
    entries,
    clock,
    random,
    logger,
    gate: maintenance,
    policy: lobbyPolicy,
  });
  // The auto list: each player's deck played by the AI in their style, against whoever joins next (docs/tcg/23).
  const auto = new AutoService({ repository: new PgAutoRepository(database), decks, games, ranking, entries, notifications, notifier: hub, secrets, clock, random, unitOfWork, logger, gate: maintenance });
  // The daily challenges: three games a day against characters the server's AI plays, a pack for all three (docs/tcg/24).
  const daily = buildDaily({ raw: content.daily, gameContent: published.content, dropTables: market.value.dropTables, games, decks, inventory, notifications, grants, audit, clock, random, unitOfWork, logger, database, gate: maintenance });
  games.onGameFinished((summary) => daily.onGameFinished(summary));
  games.onGameAborted((summary) => daily.onGameAborted(summary));
  maintenance.onClose(() => matchmaking.closeQueue());
  maintenance.onClose(async () => lobby.closeAll());
  const settlement = new PaymentSettlement({ orders: marketRepository, payments, providers: paymentProviders, receiverFor, audit, notifications, formatAmount: (units, asset) => formatAmount(units, precisionOf(paymentProviders, asset)), clock, unitOfWork, logger });
  const notificationRelay = new NotificationRelay({ notifications, listen, hub, logger });
  const boardRelay = new BoardRelay({ listen, hub, logger });

  const router = new Router();
  registerIdentityRoutes({ router, auth, cookie: { name: config.sessionCookieName, secure: config.secure }, clock });
  registerGoogleRoutes({ router, google, cookie: { name: config.sessionCookieName, secure: config.secure }, clock, logger });
  registerCatalogRoutes({ router, catalog });
  registerCollectionRoutes({ router, inventory });
  registerTradeRoutes({ router, trading });
  registerSalesRoutes({ router, sales, settlement: saleSettlement });
  registerNotificationRoutes({ router, notifications });
  registerDeckRoutes({ router, decks });
  registerStarterRoutes({ router, starters });
  registerMarketplaceRoutes({ router, marketplace, epochs, settlement });
  registerRankingRoutes({ router, ranking });
  registerPracticeRoutes({ router, practice });
  registerEntryRoutes({ router, entries });
  registerGameRoutes({ router, games });
  registerAutoRoutes({ router, auto });
  registerDailyRoutes({ router, daily });
  const pings = registerPings({ router, wall: pingWall, images: pingImages, avatars: pingAvatars, wallets, audit, clock });
  // What the server signs for the accounts it keeps: open payments of the shop and the player market, session keys, pings.
  const signer = new CustodialSigner({ custody, keyrings, payments: [marketplace, sales], chain: auth, pings, repository: custodyRepository, audit, clock });
  const walletExport = new WalletExport({ custody, repository: custodyRepository, audit, clock });
  registerCustodyRoutes({ router, signer, exports: walletExport, reauthentication: googleReauthentication({ google, secure: config.secure }) });
  const readModel = new PgOperationsReadModel(database);
  const runtime = () => ({ connections: hub.size, broadcasters: chain === null ? null : { signers: chain.signers, resourceCredits: chain.rc.levels() } });
  const monitor = new Monitor({ readModel, runtime, clock, logger, policy: alarmPolicy });
  registerMonitoringRoutes({ router, monitor, metricsToken: config.metricsToken });
  const admin = new AdminService({
    admins: config.adminAccounts,
    readModel,
    chainRepository,
    payments,
    audit,
    runtime,
    monitor,
    shopAccount: receiverFor,
    formatAmount: (units, asset) => formatAmount(units, precisionOf(paymentProviders, asset)),
    ranking,
    clock,
  });
  registerAdminRoutes({ router, admin });
  registerJackpotRoutes({ router, jackpot, admin });
  registerSeasonRoutes({ router, seasons, admin });
  registerMaintenanceRoutes({ router, maintenance, admin, version, build: config.build });
  const rateLimiter = new RateLimiter({ now: () => clock.now() });
  const http = new HttpApp({
    router,
    config: { allowedOrigins: config.allowedOrigins, trustProxy: config.trustProxy, maxBodyBytes: config.maxBodyBytes, hsts: config.secure, sessionCookieName: config.sessionCookieName },
    logger,
    rateLimiter,
    authenticate: (token) => auth.authenticate(token),
    staticFiles,
  });
  const messages = new MessageRouter();
  registerSessionMessages({ router: messages, games, matchmaking, clock });
  registerLobbyMessages({ router: messages, lobby });
  registerGameMessages({ router: messages, games });
  registerQueueMessages({ router: messages, matchmaking });
  registerAutoMessages({ router: messages, auto });
  const realtime = new WebSocketGateway({
    hub,
    router: messages,
    authenticate: (token) => auth.authenticate(token),
    onPresence: presenceHandler({ games, matchmaking, lobby }),
    clock,
    logger,
    config: { allowedOrigins: config.allowedOrigins, sessionCookieName: config.sessionCookieName, trustProxy: config.trustProxy },
    rateLimiter,
  });
  logger.info("content published", { hash: published.hash, engineVersion: published.engineVersion });
  if (chain === null) {
    logger.warn("publishing is off (no broadcaster keys, or they could not be checked): records wait in the outbox");
  }
  if (config.dataKeyIsDevelopment) {
    logger.warn("using the public development data key: set M8_DATA_KEY before selling anything");
  }
  return Object.freeze({ http, auth, google, custody, signer, keyAuditor, audit, users, sessions, challenges, catalog, inventory, decks, starters, economy, marketplace, epochs, payments, settlement, fulfilment, outbox, chain, refunds, admin, monitor, ranking, practice, seasons, entries, jackpot, prizePayouts, trading, sales, saleSettlement, notifications, notificationRelay, boardRelay, maintenance, hub, games, gameRepository, secrets, matchmaking, lobby, auto, daily, realtime });
}

/**
 * The season calendar, read from the database (copied from the data file the first time), and the prize pools its
 * seasons may name. Fails the start on a bad pool or calendar.
 * @param {{
 *   initial: import("./modules/ranking/domain/RankedSettings.js").RankedSettings,
 *   database: import("./platform/db/Database.js").Database,
 *   publish: (channel: string, payload: string) => Promise<unknown>,
 *   listen: (channel: string, onPayload: (payload: string) => void, options: { onReconnect: () => void }) => Promise<() => Promise<void>>,
 *   audit: AuditTrail,
 *   clock: import("./kernel/time.js").Clock,
 *   unitOfWork: import("./kernel/unitOfWork.js").UnitOfWork,
 *   logger: import("./kernel/logger.js").Logger,
 * }} deps
 */
async function buildSeasons({ initial, database, publish, listen, audit, clock, unitOfWork, logger }) {
  const pools = validatePrizePools(initial.prizePools, initial.seasons);
  if (!pools.ok) {
    throw new Error(`prize pools are invalid: ${pools.error.message}`);
  }
  const checkPools = (/** @type {readonly import("./modules/ranking/domain/RankedSettings.js").Season[]} */ candidate) => {
    const checked = validatePrizePools(initial.prizePools, candidate);
    return checked.ok ? null : checked.error.message;
  };
  const seasons = new SeasonCalendar({ repository: new PgSeasonRepository(database), initial, poolIds: [...pools.value.keys()], checkPools, publish, listen, audit, clock, unitOfWork, logger });
  await seasons.load();
  return { seasons, pools: pools.value };
}

/**
 * The jackpot of the seasons with a prize pool, and the watcher of its payouts. Fails the start on an unknown bank or asset.
 * @param {{
 *   settings: import("./modules/ranking/domain/RankedSettings.js").RankedSettings,
 *   pools: ReadonlyMap<string, import("./modules/jackpot/index.js").PrizePool>,
 *   wallets: ReadonlyMap<string, import("./modules/identity/application/ports.js").WalletProvider>,
 *   paymentProviders: ReadonlyMap<string, import("./modules/payments/application/ports.js").PaymentProvider>,
 *   bankFor: (network: string) => string,
 *   cursors: PgPaymentRepository,
 *   ranking: RankingService,
 *   notifications: NotificationService,
 *   database: import("./platform/db/Database.js").Database,
 *   audit: AuditTrail,
 *   clock: import("./kernel/time.js").Clock,
 *   unitOfWork: import("./kernel/unitOfWork.js").UnitOfWork,
 *   logger: import("./kernel/logger.js").Logger,
 * }} deps
 */
function buildJackpot({ settings, pools, wallets, paymentProviders, bankFor, cursors, ranking, notifications, database, audit, clock, unitOfWork, logger }) {
  for (const pool of pools.values()) {
    // Fails the start now rather than at the season's end: the bank and the asset must be known.
    bankFor(pool.network);
    precisionOf(paymentProviders, pool.asset);
  }
  const repository = new PgJackpotRepository(database);
  const jackpot = new JackpotService({
    settings,
    pools,
    bankFor,
    readBalance: (network, account, asset) => readWalletBalance(wallets.get(network), account, asset, precisionOf(paymentProviders, asset)),
    formatAmount: (units, asset) => formatAmount(units, precisionOf(paymentProviders, asset)),
    ranking,
    repository,
    notifications,
    audit,
    clock,
    unitOfWork,
    logger,
  });
  const networks = [...new Set([...pools.values()].map((pool) => pool.network))];
  const prizePayouts = new PrizePayoutWatcher({ repository, cursors, providers: paymentProviders, bankFor, networks, audit, clock, logger });
  return { jackpot, prizePayouts };
}

/**
 * The house's decks a user plays: those of their account when it is a house account on the game's own network.
 * @param {{
 *   raw: Readonly<{ decks: unknown, accounts: unknown }>,
 *   gameContent: import("@magic8/engine/domain/content/GameContent.js").GameContent,
 *   users: { findById: (id: string) => Promise<{ network: string, account: string } | null> },
 *   network: string,
 * }} deps
 * @returns {(userId: string) => Promise<readonly import("@magic8/engine/domain/decks/DeckList.js").DeckList[]>}
 */
function houseDecksOf({ raw, gameContent, users, network }) {
  const validated = validateHouseDecks(raw, gameContent);
  if (!validated.ok) {
    throw new Error(`the house players' decks are invalid: ${validated.error.message}`);
  }
  const house = validated.value;
  if (house.size === 0) {
    return async () => [];
  }
  return async (userId) => {
    const user = await users.findById(userId);
    return user === null || user.network !== network ? [] : (house.get(user.account) ?? []);
  };
}

/**
 * What `account` holds of `asset` on the chain, in units; null when the wallet cannot tell.
 * @param {import("./modules/identity/application/ports.js").WalletProvider | undefined} wallet
 * @param {string} account
 * @param {string} asset
 * @param {number} precision
 */
async function readWalletBalance(wallet, account, asset, precision) {
  const balances = await wallet?.balancesOf?.(account);
  const amount = balances?.ok ? balances.value.find((balance) => balance.asset === asset)?.amount : undefined;
  return amount === undefined ? null : parseAmount(amount, precision);
}

/**
 * The Chaos Wheel from its data; content without one spins no wheel (every game by the plain rules).
 * @param {unknown} raw
 * @returns {ChaosWheel}
 */
function chaosWheelOf(raw) {
  if (raw === null || raw === undefined) {
    return ChaosWheel.STILL;
  }
  const wheel = ChaosWheel.fromPlain(raw);
  if (!wheel.ok) {
    throw new Error(`the chaos wheel is invalid: ${wheel.error.message}`);
  }
  return wheel.value;
}

/**
 * The daily challenges, from their data (roster, tracks and the AI's decks), checked against the game content and the shop's drop tables.
 * @param {{
 *   raw: Readonly<{ roster: unknown, tracks: unknown, aiDecks: unknown }>,
 *   gameContent: import("@magic8/engine/domain/content/GameContent.js").GameContent,
 *   dropTables: ReadonlyMap<string, { table: import("@magic8/protocol").DropTable, hash: string }>,
 *   games: GameService, decks: DeckService, inventory: InventoryService, notifications: NotificationService, grants: GrantPublisher,
 *   audit: AuditTrail, clock: import("./kernel/time.js").Clock, random: import("./kernel/random.js").SecureRandom,
 *   unitOfWork: import("./kernel/unitOfWork.js").UnitOfWork, logger: import("./kernel/logger.js").Logger,
 *   database: import("./platform/db/Database.js").Database, gate: { assertOpen: (what: string) => void },
 * }} deps
 */
function buildDaily({ raw, gameContent, dropTables, games, decks, inventory, notifications, grants, audit, clock, random, unitOfWork, logger, database, gate }) {
  const aiDecks = buildAiDecks(raw.aiDecks, gameContent);
  if (!aiDecks.ok) {
    throw new Error(`the AI's decks are invalid: ${aiDecks.error.message}`);
  }
  const roster = validateDailyRoster(raw.roster, gameContent, aiDecks.value);
  if (!roster.ok) {
    throw new Error(`daily challenge roster is invalid: ${roster.error.message}`);
  }
  const tracks = validateDailyTracks(raw.tracks, { hasDropTable: (id) => dropTables.has(id) });
  if (!tracks.ok) {
    throw new Error(`daily challenge tracks are invalid: ${tracks.error.message}`);
  }
  const rewarder = new DailyRewarder({ dropTable: (id) => dropTables.get(id), inventory, notifications, notificationKind: NotificationKind.DAILY_REWARD, countCards, random, grants });
  return new DailyChallengeService({ repository: new PgDailyRepository(database), schedule: new DailySchedule(roster.value), tracks: tracks.value, games, decks, rewarder, audit, clock, unitOfWork, logger, gate });
}

/** Anchoring states that prove a payload is on chain. */
const ANCHORED = new Set(["INCLUDED", "IRREVERSIBLE"]);

/**
 * The precision of any asset a payment provider can verify (refunds may be
 * in an asset the shop does not accept, e.g. SBD sent by mistake).
 * @param {ReadonlyMap<string, { supportedAssets: () => readonly { asset: string, precision: number }[] }>} providers
 * @param {string} asset
 */
function precisionOf(providers, asset) {
  for (const provider of providers.values()) {
    const found = provider.supportedAssets().find((candidate) => candidate.asset === asset);
    if (found !== undefined) {
      return found.precision;
    }
  }
  throw new Error(`no payment provider knows the asset ${asset}`);
}

/**
 * The checks of signed moves (docs/tcg/12): session keys are authorised by a
 * posting key of the account (the wallet checks it like a login), moves are
 * signed by the session key (P-256).
 * @param {import("./modules/identity/application/ports.js").WalletProvider | undefined} wallet
 * @param {((message: string, signature: string, key: string) => boolean) | undefined} verifyMoveSignature
 * @returns {import("./modules/gameplay/application/ports.js").MoveSignatures | null}
 */
function moveSignatures(wallet, verifyMoveSignature) {
  if (wallet === undefined || verifyMoveSignature === undefined) {
    return null;
  }
  return Object.freeze({
    authorizesSession: async ({ account, message, signature }) => (await wallet.verifyLogin({ account, message, signature })).ok,
    verifiesMove: verifyMoveSignature,
  });
}

/**
 * The optional adapters of createServerApp, with their defaults.
 * @param {Parameters<typeof createServerApp>[0]} deps
 */
function optionalAdapters({ staticFiles = null, publishing = null, ackSigner = null, verifyMoveSignature = undefined, version = null, pingWall = null, pingImages = null, pingAvatars = null, keyrings = new Map(), googleSignIn = null }) {
  return { staticFiles, publishing, ackSigner, verifyMoveSignature, version, pingWall, pingImages, pingAvatars, keyrings, googleSignIn };
}

/**
 * Sharing games as pings on cur8.fun, when the server knows where the walls are.
 * @param {{ router: import("./platform/http/Router.js").Router, wall: import("./modules/pings/application/PingService.js").PingWallReader | null, images: import("./modules/pings/application/PingService.js").ImageHost | null, avatars: import("./modules/pings/application/AvatarProxy.js").AvatarSource | null, wallets: ReadonlyMap<string, object>, audit: AuditTrail, clock: import("./kernel/time.js").Clock }} deps
 */
function registerPings({ router, wall, images, avatars, wallets, audit, clock }) {
  if (wall === null) {
    return null;
  }
  const proxy = avatars === null ? null : new AvatarProxy({ source: avatars, clock });
  const pings = new PingService({ wall, images, wallets, audit, clock });
  registerPingRoutes({ router, pings, avatars: proxy });
  return pings;
}

/**
 * Signing in with Google, when Google's OAuth and join.cur8's account creation are given (docs/tcg/29-google.md).
 * @param {{ adapters: { oauth: any, accounts: any, clientId: string } | null, database: import("./platform/db/Database.js").Database, users: PgUserRepository, custody: KeyCustody, auth: AuthService, wallet: any, secrets: SecretBox, clock: any, random: any, audit: AuditTrail, unitOfWork: any, logger: any, publicOrigin: string }} deps
 */
function buildGoogleSignIn({ adapters, database, publicOrigin, ...shared }) {
  if (adapters === null) {
    return null;
  }
  return new GoogleSignIn({ ...adapters, ...shared, identities: new PgGoogleIdentityRepository(database), redirectUri: `${publicOrigin}/api/auth/google/callback` });
}

/**
 * The tunable policies of createServerApp (tests shorten times, lower limits).
 * @param {Parameters<typeof createServerApp>[0]} deps
 */
function policiesOf({ identityPolicyOverrides = {}, marketplacePolicy = {}, salesPolicy = {}, timePolicy = {}, chainPolicies = {}, alarmPolicy = {}, lobbyPolicy = {} }) {
  return { identityPolicyOverrides, marketplacePolicy, salesPolicy, timePolicy, chainPolicies, alarmPolicy, lobbyPolicy };
}

/**
 * The broadcaster, the tracker and the Resource Credits monitor of one network.
 * @param {{ publishing: { transactions: any, reader: any }, rootAccount: string, database: import("./platform/db/Database.js").Database, clock: any, random: any, unitOfWork: any, logger: any, policies: { broadcast?: object, tracker?: object, rc?: object }, ackKey: string | null }} deps
 */
function buildPublishing({ publishing, rootAccount, database, clock, random, unitOfWork, logger, policies, ackKey }) {
  const { transactions, reader } = publishing;
  assertImplements(transactions, TRANSACTION_PROVIDER_METHODS, "TransactionProvider");
  assertImplements(reader, PUBLICATION_READER_METHODS, "PublicationReader");
  const repository = new PgChainRepository(database);
  const rc = new RcMonitor({ transactions, reader, repository, clock, logger, policy: policies.rc });
  const manifests = new ManifestWatcher({ reader, rootAccount, logger, ackKey });
  const broadcaster = new ChainBroadcaster({ repository, transactions, resources: rc, authorization: manifests, clock, random, unitOfWork, logger, policy: policies.broadcast });
  const tracker = new ChainTracker({ repository, reader, signers: transactions.signers, clock, unitOfWork, logger, policy: policies.tracker });
  return Object.freeze({ network: transactions.network, signers: transactions.signers, repository, rc, manifests, broadcaster, tracker });
}
