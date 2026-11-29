/**
 * The match board. Reads the human's perspective snapshot from the
 * MatchSession, lays it out (BoardLayout), animates it (MatchPresenter),
 * turns taps into commands (MatchInteraction) and submits them through the
 * session. Everything here is presentation state; the engine is never
 * touched directly.
 *
 * The widget tree is rebuilt on every snapshot and on every interaction
 * step; card visuals live in the presenter and survive rebuilds, which is
 * what keeps animations continuous.
 *
 * A session with no human player is a spectator's: the first seat sits at
 * the bottom, no hand is shown (the server never sends one), and nothing
 * can be played. A session with no human player but a seat to view from
 * (the replay of a player's own auto game) is watched from that seat: the
 * board is the one the player sees when they play — their hand, "Your
 * turn", the help — but nothing can be played on it. A replay's side panel
 * picks how fast it plays (ReplayPace), and the board tells the pace when
 * it is still showing a move.
 *
 * A session that offers an opening toss has it played first (CoinFlip,
 * drawn by CoinTossNode over the board): until the coin has landed and the
 * verdict faded, nothing can be played and the board does not tell whose
 * turn it is. A session whose game spun the Chaos Wheel (docs/tcg/30) has
 * the wheel played next (WheelSpin, drawn by ChaosWheelNode), and play is
 * held back the same way until it has stopped and faded. Then the scene asks
 * the session to `begin()`.
 *
 * Moves wait their turn the same way: while the board is still playing out
 * what happened (the presenter is busy) or a move is on its way to the
 * server, nothing can be played — cards and buttons go quiet and come back
 * once it is over. Inspecting cards, cancelling and conceding stay open.
 *
 * The other side is paced too. The AI decides in an instant and a remote
 * opponent's moves arrive whenever they are made, so each update is taken
 * with the state it led to and shown only once the board has finished
 * showing the one before: every move is seen, one after another.
 *
 * Within an update, what a move set off is played link by link (StepBeats):
 * a cast, then — once its beams strike — what it did; a creature dying,
 * then — once the rune of its death ability strikes — what that did. Each
 * beat is laid out from the state as it stood at that point, so nothing is
 * on the board before the card that caused it has been seen to act.
 *
 * When the match ends, the blow that ended it plays out first, then the end
 * itself (GameOverSequence, drawn by GameOverNode over the board): the
 * fallen crystal breaks, the table darkens, the outcome comes down. Only
 * then is the result offered: the two players face to face (MatchResultNode),
 * the winner crowned, the loser's portrait cracked.
 *
 * What the board shows is heard too (MatchSoundscape): each beat's sounds
 * land with its animations, the moments over the table, the toss and the
 * end are heard stage by stage, and the last seconds of the player's clock tick.
 * The sound settings open from the battle log: its panel's header, or on a
 * compact board the log's dialog.
 *
 * On a compact screen (a phone in landscape) the board is the compact one:
 * a slim action column instead of the sidebar, its last row opening the
 * battle log and conceding; and on a phone, or played by touch, a hand card
 * is picked first — held up large to be read — and played with "Play".
 *
 * The tutorial is a match with a coach (TutorialCoach): its lessons are read
 * on a card over the board, which waits (no update is shown) until "Next",
 * the table dimmed round what the lesson is about; its tasks are a line over
 * the middle of the table (and the side panel's prompt), and only what a
 * task names glows and answers a tap. Rings and arrows point at what the
 * coach talks about (CoachCard).
 * Leaving it is not conceding: the player just goes back Home.
 *
 * Any other match the player plays has the help (HelpSettings), unless they
 * turned it off: the "?" in the banner's left margin (or H) turns it off and
 * on again. While it is on and the player has a move to make, it shouts
 * rather than explains (HelpOverlay): a two-word headline over the table
 * ("ATTACK!"), and on every card, portrait or button that can be used now a
 * pulsing ring, a bouncing arrow and a one-word label of what it does
 * ("BLOCK", "CLICK!"), in the colour of the move (matchHelp). Unlike the
 * tutorial it allows everything and never holds the board.
 *
 * An online game between two people has a chat (docs/tcg/28-chat.md): the
 * speech bubble beside the help's "?" (or C) opens it over the board, with a
 * count of the lines not read yet. What a player says shows as a bubble by
 * their seat, as a challenge's character speaks; every line also goes in the
 * battle log. Those watching chat too, and everyone at the table reads
 * them: having no seat, their lines show as bubbles stacked in the top
 * corner of the table (CommentStack), and in the log and the dialog. A
 * challenge has the chat too: the player talks with those watching.
 */
import { concede, endPhase, endTurn } from "@magic8/engine/domain/commands/commandFactories.js";
import { SoundCue } from "../../application/audio/SoundCue.js";
import { REPLAY_SPEEDS, ReplayPace, ReplaySpeed } from "../../application/auto/ReplayPace.js";
import { helpFor } from "../../application/help/matchHelp.js";
import { describeCondition } from "../../application/match/describeCondition.js";
import { TutorialCoach } from "../../application/tutorial/TutorialCoach.js";
import { GameEndReason } from "@magic8/engine/domain/game/GameEventType.js";
import { KeyMap, isKey } from "../../input/KeyMap.js";
import { Highlight, InteractionMode, MatchInteraction } from "../../input/interaction/MatchInteraction.js";
import { BattleLogNode, createLogScroll } from "../board/BattleLogNode.js";
import { BoardNode } from "../board/BoardNode.js";
import { CardNode } from "../board/CardNode.js";
import { ClockNode } from "../board/ClockNode.js";
import { CoachFocus, CoachHint, CoachSpotlight, buildCoachCard } from "../board/CoachCard.js";
import { CoinFlip } from "../board/CoinFlip.js";
import { CoinTossNode } from "../board/CoinTossNode.js";
import { ChaosWheelNode } from "../board/ChaosWheelNode.js";
import { WheelSpin } from "../board/WheelSpin.js";
import { EffectsNode } from "../board/EffectsNode.js";
import { GameOverNode } from "../board/GameOverNode.js";
import { HelpHeadline, HelpPointers, rowPointers } from "../board/HelpOverlay.js";
import { GameOverMood, GameOverSequence } from "../board/GameOverSequence.js";
import { computeBoardLayout } from "../board/BoardLayout.js";
import { MatchPresenter } from "../board/MatchPresenter.js";
import { MatchResultNode, Standing } from "../board/MatchResultNode.js";
import { MatchSoundscape } from "../board/MatchSoundscape.js";
import { PickedCardNode } from "../board/PickedCardNode.js";
import { PlayerNode, lifeCrystalCentre, resourceRects } from "../board/PlayerNode.js";
import { SpeechBubble } from "../board/SpeechBubble.js";
import { CommentStack } from "../board/CommentStack.js";
import { buildShareDialog } from "../board/ShareDialog.js";
import { buildChatDialog } from "../board/ChatDialog.js";
import { ChatFrom, MAX_CHAT_LENGTH } from "../../application/online/MatchChat.js";
import { boardFaceProfile } from "../cards/CardRenderer.js";
import { cardFaceLayout } from "../cards/CardFace.js";
import { splitIntoBeats } from "../board/StepBeats.js";
import { LogKind, describeEvent } from "../board/eventLog.js";
import { CardDetail } from "../cards/CardDetail.js";
import { StatBreakdown, statLines } from "../cards/StatBreakdown.js";
import { drawTableBackdrop } from "../ui/backdrop.js";
import { Button } from "../ui/Button.js";
import { IconButton } from "../ui/IconButton.js";
import { Icon } from "../ui/icons.js";
import { buildConfirmModal } from "../ui/ConfirmModal.js";
import { buildAudioSettingsModal } from "./audioSettings.js";
import { Label } from "../ui/Label.js";
import { Modal } from "../ui/Modal.js";
import { Panel, PANEL_INSET } from "../ui/Panel.js";
import { RichTextBlock } from "../ui/RichText.js";
import { TextBlock } from "../ui/TextBlock.js";
import { Scene } from "./Scene.js";
import { SceneId } from "./sceneIds.js";

/** The whole match, in practice; the log scrolls. */
/**
 * What the board needs of the Chaos Wheel: its slices, to draw it spinning and to name the one a game was played by.
 * @typedef {Pick<import("@magic8/engine/domain/conditions/ChaosWheel.js").ChaosWheel, "slices" | "totalWeight" | "slice">} BoardWheel
 */
/** No wheel: no slice is ever shown. @type {BoardWheel} */
const NO_WHEEL = Object.freeze({ slices: Object.freeze([]), totalWeight: 0, slice: () => undefined });
const MAX_LOG_ENTRIES = 200;
/** Updates allowed to wait their turn (however many beats each has); past this the oldest are shown at once, unanimated, so a fast match cannot leave the board far behind. */
const MAX_BACKLOG = 6;
const TOSS_BANNER = "Coin toss · who plays first?";
const SIDEBAR = Object.freeze({ inset: 12, buttonHeight: 48, gap: 8, titleHeight: 36, phaseHeight: 26, promptTop: 84, promptHeight: 64, buttonsTop: 156, footerHeight: 0 });
/**
 * The compact board's action column; its footer row holds the log button (`logWidth`) and leaving (Concede). Both are
 * too narrow for the plate's ornate ends: they keep the drawn slab, so their labels are written whole.
 */
const COMPACT_SIDEBAR = Object.freeze({ inset: 8, buttonHeight: 46, gap: 6, titleHeight: 30, phaseHeight: 20, promptTop: 54, promptHeight: 58, buttonsTop: 116, footerHeight: 46, logWidth: 52 });
const LOG = Object.freeze({ inset: 8, headerHeight: 30 });
/** The Sound button in the log panel's header, and in the log dialog beside Close. */
const SOUND_BUTTON = Object.freeze({ width: 84, height: 26, dialogWidth: 110 });
/** The battle log opened from a compact board's action column, as large as the screen allows. */
const LOG_MODAL = Object.freeze({ width: 600, height: 380, margin: 10 });
/** The most room one of the game's rules takes in the Rules dialog (two lines of body text). */
const RULE_LINE_HEIGHT = 72;
/** The result dialog: its size, where the title, the duel and the buttons sit, and the room a tutorial's closing line takes. */
const GAME_OVER = Object.freeze({ width: 800, height: 480, top: 22, title: 84, duelGap: 6, buttonHeight: 52, buttonGap: 14, foot: 22, line: 32 });
const COMPACT_GAME_OVER = Object.freeze({ width: 700, height: 370, top: 12, title: 60, duelGap: 0, buttonHeight: 46, buttonGap: 12, foot: 14, line: 26 });
const INSPECT = Object.freeze({ width: 448, height: 640, card: Object.freeze({ width: 380, height: 540 }) });
/** A compact screen's inspect view: the card on the left, Close beside it. */
const COMPACT_INSPECT = Object.freeze({ width: 420, height: 376, card: Object.freeze({ width: 244, height: 342 }), close: Object.freeze({ width: 118, height: 46 }) });
/** Rows of a creature's stat breakdown under the inspected card (wide) or under Close (compact), and the gap before them. */
const INSPECT_STATS = Object.freeze({ wideRow: 26, compactRow: 22, gap: 12 });
/** Marks that invite a tap, dropped while moves are held back. @type {ReadonlySet<string>} */
const INVITING = new Set([Highlight.PLAYABLE, Highlight.TARGETABLE]);
/** How far the help's headline keeps from the help button and the clock either side of it. */
const HELP_GAP = 6;
/** How long the viewer's own chat line stays by their seat (it covers their hand), in ms. */
const OWN_LINE_MS = 3500;
/** What the unread count on the chat button shows at most. */
const MAX_UNREAD_SHOWN = 9;
/** Why a chat line did not go, in the player's words. @type {Readonly<Record<string, string>>} */
const CHAT_REFUSALS = Object.freeze({
  CHAT_TOO_FAST: "Slow down a moment, then try again.",
  NOT_IN_GAME: "The chat of this game is closed.",
  GAME_NOT_ACTIVE: "The chat opens once the game has started.",
});
/** A replay's speeds, as its side panel names them. */
const SPEED_TEXT = Object.freeze({ [ReplaySpeed.NORMAL]: "Normal", [ReplaySpeed.FAST]: "Fast", [ReplaySpeed.VERY_FAST]: "Very fast" });

/**
 * @typedef {ReturnType<import("../../application/match/MatchSession.js").MatchSession["snapshotFor"]>} Snapshot
 * @typedef {Readonly<{ snapshot: Snapshot, events: readonly Readonly<Record<string, unknown>>[], outcome?: readonly Readonly<Record<string, unknown>>[], chained: boolean }>} Step one beat of an update as the board shows it: the state
 *   it led to, and what happened on the way; `outcome`, what it announces is going to do (the next beat's events);
 *   `chained` when it carries on from the beat before, and is shown once what that one announced has struck
 */

export class MatchScene extends Scene {
  /** @type {(cardId: string) => string | null} */
  #rarityOf;
  /** @type {import("../../application/match/MatchSession.js").MatchSession | import("../../application/online/RemoteMatchSession.js").RemoteMatchSession | null} */
  #session = null;
  /** Where "Play again" leads: deck selection for practice, the lobby for online games. */
  /** @type {string} */
  #againScene = SceneId.DECK_SELECTION;
  /** What that screen is opened with again (a replay's: the games it was picked from). @type {Readonly<Record<string, unknown>>} */
  #againParams = Object.freeze({});
  /** @type {(() => void) | null} */
  #unsubscribe = null;
  #playerId = "";
  #spectating = false;
  /** Watched from a seat nobody plays here: the player's own replay. */
  #watching = false;
  /** How fast a replay plays, when the match is one. @type {ReplayPace | null} */
  #pace = null;
  /** @type {MatchInteraction | null} */
  #interaction = null;
  #presenter;
  /** @type {Snapshot | null} */
  #snapshot = null;
  /** @type {import("../board/BoardLayout.js").BoardLayout | null} */
  #layout = null;
  /** @type {import("../board/eventLog.js").LogEntry[]} */
  #log = [];
  /** Where the log is scrolled to, kept across rebuilds. */
  #logScroll = createLogScroll();
  #gameOverShown = false;
  /** When the result was first offered, on the board's clock (`#elapsedMs`): its duel plays in from there. */
  #resultSinceMs = 0;
  /** The opening coin toss being played, null once it is over (or when there was none). @type {CoinFlip | null} */
  #coinFlip = null;
  /** The Chaos Wheel being spun after the toss, null once it is over (or when the game did not spin it). @type {WheelSpin | null} */
  #wheelSpin = null;
  /** The Chaos Wheel, to name the slice a game was played by. @type {BoardWheel} */
  #wheel;
  #now;
  /** The clock's last displayed whole second, so ticking asks for a redraw only when the number on screen would change. @type {number | null} */
  #clockSecondShown = null;
  /** A move sent to the server and not yet answered: another one would carry the same game version and be refused. */
  #submitting = false;
  /** Whether the widgets were last built with play held back, so the tree is rebuilt when that changes. */
  #builtBusy = false;
  /** Beats that arrived while the board was still showing an earlier one, oldest first. @type {Step[]} */
  #backlog = [];
  /** The state the latest update led to: the next one is staged from it. @type {Snapshot | null} */
  #taken = null;
  /** The end of the match being played out, before the result is offered; null until the match ends. @type {GameOverSequence | null} */
  #ending = null;
  /** What the board sounds like; null until the scene is entered. @type {MatchSoundscape | null} */
  #soundscape = null;
  /** The game's sound settings, when the game has sound. @type {import("./audioSettings.js").AudioControls & { subscribe: (listener: (settings: import("../../application/audio/AudioSettings.js").AudioSettings) => void) => () => void } | undefined} */
  #audio;
  /** @type {(() => void) | null} */
  #unsubscribeAudio = null;
  /** The tutorial's coach, when this match is the tutorial. @type {TutorialCoach | null} */
  #coach = null;
  /** Whether the widgets were last built with the coach's lesson card on the board. */
  #builtLesson = false;
  /** Time on the board, for the coach's pulsing ring. */
  #elapsedMs = 0;
  /** Whether the match help is on, when the game has it. @type {import("../../application/help/HelpSettings.js").HelpSettings | undefined} */
  #help;
  /** A seat's name when it is a daily challenge's character, not a STEEM account. @type {(account: string) => string | null} */
  #characterName;
  /** After a daily challenge, what the way back to the challenges offers. @type {(account: string, outcome: "win" | "loss" | "draw") => string | null} */
  #challengeStep;
  /** @type {(() => void) | null} */
  #unsubscribeHelp = null;
  /** What a daily challenge's character says, when the game has characters. @type {Pick<import("../../application/daily/CharacterVoice.js").CharacterVoice, "subscribe" | "justSaidIn"> | undefined} */
  #voice;
  /** @type {(() => void) | null} */
  #unsubscribeVoice = null;
  /** The line showing by the opponent's seat (the top one): a challenge's character's, or the player's in the chat. */
  #speech = new SpeechBubble();
  /** The line showing by the bottom seat: the viewer's own in the chat (a spectator's: the first player's). */
  #ownSpeech = new SpeechBubble();
  /** What those watching say: bubbles in the top corner of the table. */
  #comments = new CommentStack();
  /** The online game's chat, when the board offers it. @type {import("../../application/online/MatchChat.js").MatchChat | null} */
  #chat = null;
  /** @type {(() => void) | null} */
  #unsubscribeChat = null;
  /** Lines said while the chat was closed. */
  #chatUnread = 0;
  /** The line being typed, kept while the board rebuilds the dialog. */
  #chatDraft = "";
  /** Why the last line did not go; null once one goes. @type {import("../board/ChatDialog.js").ChatNotice | null} */
  #chatNotice = null;
  /** A line on its way to the server. */
  #chatSending = false;
  /** Where the dialog's lines are scrolled to. */
  #chatScroll = createLogScroll();
  /** The online game on the board (null: a local one). @type {string | null} */
  #gameId = null;
  /** Sharing a finished online game as a ping on cur8.fun, when the game offers it. @type {Pick<import("../../application/social/GameSharing.js").GameSharing, "canShare" | "textFor" | "cardFor" | "pictureFor" | "share"> | undefined} */
  #sharing;
  /** Whether this game has been shared already. */
  #shared = false;
  /** The picture of this game that sharing will post, once painted. @type {import("../../application/ports/ShareImage.contract.js").SharePicture["image"] | null} */
  #sharePicture = null;

  /** @param {import("./Scene.js").SceneServices} services */
  /**
   * @param {import("./Scene.js").SceneServices} services
   * @param {{ rarityOf?: (cardId: string) => string | null, now?: () => number, audio?: MatchScene["audio"], help?: import("../../application/help/HelpSettings.js").HelpSettings, characterName?: (account: string) => string | null, challengeStep?: (account: string, outcome: "win" | "loss" | "draw") => string | null, voice?: MatchScene["voice"], sharing?: MatchScene["sharing"], wheel?: BoardWheel }} [cards] how rare a card is, for the inspect view; `now`: for the decision clock;
   *   `audio`: the sound settings (AudioService), opened from the battle log; `help`: whether the match help is on; `characterName`: a daily challenge's character's name, from its seat;
   *   `challengeStep`: after a daily challenge, what going back to the challenges offers ("Next challenge"), from the character's seat;
   *   `voice`: what the character says, shown as a bubble by its seat; `sharing`: posting the result as a ping on cur8.fun;
   *   `wheel`: the Chaos Wheel, whose slices the games name (none: the still wheel, no slice is shown)
   */
  constructor(services, { rarityOf = () => null, now = () => Date.now(), audio, help, characterName = () => null, challengeStep = () => null, voice, sharing, wheel = NO_WHEEL } = {}) {
    super(services);
    this.#wheel = wheel;
    this.#characterName = characterName;
    this.#challengeStep = challengeStep;
    this.#voice = voice;
    this.#sharing = sharing;
    this.#rarityOf = rarityOf;
    this.#now = now;
    this.#audio = audio;
    this.#help = help;
    this.#presenter = new MatchPresenter(services.theme.animation, { playerName: (player) => this.#hudName(player) });
  }

  /** The match on screen (null before the scene is entered). */
  get session() {
    return this.#session;
  }

  /**
   * @param {Readonly<Record<string, unknown>>} params `{ session: MatchSession | RemoteMatchSession, againScene?: string, againParams?: object, coach?: TutorialCoach }`:
   *   `againParams`, what `againScene` is opened with; with a coach, the match is the tutorial
   */
  enter(params) {
    this.#againScene = typeof params.againScene === "string" ? params.againScene : SceneId.DECK_SELECTION;
    this.#againParams = paramsOrNone(params.againParams);
    const session = /** @type {import("../../application/match/MatchSession.js").MatchSession | undefined} */ (params.session);
    if (session === undefined) {
      this.services.logger.error("MatchScene entered without a session");
      this.services.navigate(SceneId.HOME);
      return;
    }
    this.#session = session;
    this.#coach = params.coach instanceof TutorialCoach ? params.coach : null;
    this.#builtLesson = false;
    this.#seatAt(session);
    this.#gameOverShown = false;
    this.#ending = null;
    this.#backlog = [];
    this.#log = [];
    this.#logScroll = createLogScroll();
    this.#interaction = new MatchInteraction(this.#playerId, { confirmPlays: this.#confirmsPlays() });
    this.#soundscape = new MatchSoundscape({ sound: this.services.sound, animation: this.services.theme.animation, viewerId: this.#spectating ? "" : this.#playerId });
    const toss = session.openingToss;
    this.#coinFlip = toss === null ? null : new CoinFlip({ toss, animation: this.services.theme.animation });
    this.#wheelSpin = this.#spinFor(session);
    this.#unsubscribe = session.subscribe((update) => this.#onUpdate(update));
    // Muted from anywhere (M): the Sound buttons say so without a rebuild.
    this.#unsubscribeAudio = this.#audio?.subscribe((settings) => {
      for (const id of ["sound", "logModal.sound"]) {
        const button = (this.modal ?? this.root).findById(id) ?? this.root.findById(id);
        if (button instanceof Button) {
          button.text = soundLabel(settings);
        }
      }
      this.services.requestRender();
    }) ?? null;
    this.#unsubscribeHelp = this.#help?.subscribe(() => this.#rebuild()) ?? null;
    this.#gameId = gameIdOf(session);
    this.#shared = false;
    this.#sharePicture = null;
    this.#listenToCharacter();
    this.#listenToChat(session);
    this.#taken = session.snapshotFor(this.#playerId);
    this.#show({ snapshot: this.#taken, events: [], chained: false }, false);
    if (!this.isTossing) {
      this.#begin();
    }
  }

  /**
   * The wheel to spin before the first turn: the session's opening slice, when this board knows the wheel it is on.
   * @param {import("../../application/match/MatchSession.js").MatchSession | import("../../application/online/RemoteMatchSession.js").RemoteMatchSession} session
   * @returns {WheelSpin | null}
   */
  #spinFor(session) {
    const sliceId = session.openingSpin ?? null;
    if (sliceId === null || this.#wheel.slice(sliceId) === undefined) {
      return null;
    }
    return new WheelSpin({ wheel: this.#wheel, sliceId, animation: this.services.theme.animation });
  }

  /**
   * Whose side the board shows: the human's, else the seat the session is watched from, else nobody's (a spectator's).
   * @param {import("../../application/match/MatchSession.js").MatchSession | import("../../application/online/RemoteMatchSession.js").RemoteMatchSession} session
   */
  #seatAt(session) {
    this.#playerId = session.humanPlayerIds[0] ?? viewerIdOf(session) ?? "";
    this.#spectating = this.#playerId === "";
    this.#watching = session.humanPlayerIds.length === 0 && !this.#spectating;
    this.#pace = paceOf(session);
    this.#pace?.follow(() => this.isBusy);
  }

  exit() {
    this.#pace?.follow(null);
    this.#unsubscribe?.();
    this.#unsubscribe = null;
    this.#unsubscribeAudio?.();
    this.#unsubscribeAudio = null;
    this.#unsubscribeHelp?.();
    this.#unsubscribeHelp = null;
    this.#unsubscribeVoice?.();
    this.#unsubscribeVoice = null;
    this.#unsubscribeChat?.();
    this.#unsubscribeChat = null;
    this.#coinFlip = null;
    this.#wheelSpin = null;
  }

  /** What a daily challenge's character says, if the scene shows its lines. */
  get voice() {
    return this.#voice;
  }

  /** Sharing finished games as pings, if the scene offers it. */
  get sharing() {
    return this.#sharing;
  }

  /** Hears the character of this game: the line just said as the board opened, then each new one. */
  #listenToCharacter() {
    this.#speech = new SpeechBubble();
    const voice = this.#voice;
    const gameId = this.#gameId;
    if (voice === undefined || gameId === null) {
      return;
    }
    /** @param {import("../../application/daily/DailyCompanion.js").Speech} speech */
    const hear = (speech) => {
      if (speech.gameId === gameId) {
        this.#speech.say({ name: speech.opponent.name, line: speech.line });
        this.services.requestRender();
      }
    };
    const said = voice.justSaidIn(gameId);
    if (said !== null) {
      hear(said);
    }
    this.#unsubscribeVoice = voice.subscribe(hear);
  }

  /**
   * Hears the game's chat, when it has one (an online game): what was said
   * before the board opened goes in the log, then each new line as it comes.
   * @param {import("../../application/match/MatchSession.js").MatchSession | import("../../application/online/RemoteMatchSession.js").RemoteMatchSession} session
   */
  #listenToChat(session) {
    this.#ownSpeech = new SpeechBubble();
    this.#comments = new CommentStack();
    this.#chat = "chat" in session ? session.chat : null;
    this.#chatUnread = 0;
    this.#chatDraft = "";
    this.#chatNotice = null;
    this.#chatSending = false;
    this.#chatScroll = createLogScroll();
    const chat = this.#chat;
    if (chat === null) {
      return;
    }
    this.#log = [...this.#log, ...chat.lines.map(chatEntry)].slice(-MAX_LOG_ENTRIES);
    this.#unsubscribeChat = chat.subscribe((line) => this.#hearChat(line));
  }

  /**
   * A line said at the table: by its speaker's seat when a player said it,
   * stacked in a corner of the table when someone watching did; in the log either way.
   * @param {import("../../application/online/MatchChat.js").ChatLine} line
   */
  #hearChat(line) {
    const chat = /** @type {import("../../application/online/MatchChat.js").MatchChat} */ (this.#chat);
    this.#log = [...this.#log, chatEntry(line)].slice(-MAX_LOG_ENTRIES);
    if (line.from === ChatFrom.PLAYER) {
      const bottom = line.seat === (this.#layout?.me.id ?? this.#playerId);
      const own = bottom && !this.#spectating;
      (bottom ? this.#ownSpeech : this.#speech).say({ name: `@${line.account}`, line: line.text, ...(own ? { lifeMs: OWN_LINE_MS } : {}) });
    } else {
      this.#comments.say({ name: `@${line.account} · watching`, line: line.text });
    }
    if (this.modal?.id !== "chat" && !chat.isOwn(line)) {
      this.#chatUnread += 1;
    }
    this.#rebuild();
  }

  /** Whether the board offers the chat: an online game (a challenge too: those watching read the player), not a replay. */
  get #offersChat() {
    return this.#chat !== null && !this.#watching && this.#snapshot !== null;
  }

  /**
   * The chat's button, beside the help's (in its place when the help is not offered), with the lines not read yet.
   * @param {import("../board/BoardLayout.js").BoardLayout} layout
   */
  #buildChatButton(layout) {
    if (!this.#offersChat) {
      return;
    }
    const unread = this.#chatUnread;
    const badge = unread === 0 ? null : unreadText(unread);
    this.root.add(new IconButton({ id: "chat.open", ...this.#chatButtonArea(layout), icon: Icon.CHAT, badge, variant: "secondary", enabled: !this.isTossing, onActivate: () => this.#showChat() }));
  }

  /** @param {import("../board/BoardLayout.js").BoardLayout} layout */
  #chatButtonArea(layout) {
    return this.#offersHelp ? layout.chat : layout.help;
  }

  /** The chat over the board; the match plays on underneath. */
  #showChat() {
    const chat = this.#chat;
    if (chat === null) {
      return;
    }
    this.#chatUnread = 0;
    const dialog = buildChatDialog({
      viewport: this.services.viewport,
      spectating: this.#spectating,
      entries: chat.lines.map(chatEntry),
      scroll: this.#chatScroll,
      draft: this.#chatDraft,
      maxLength: MAX_CHAT_LENGTH,
      notice: this.#chatNotice,
      muted: chat.muted,
      sending: this.#chatSending,
      onDraft: (text) => {
        this.#chatDraft = text;
      },
      onSend: (text) => void this.#sendChat(text),
      onMute: () => {
        chat.setMuted(!chat.muted);
        this.#showChat();
      },
      onClose: () => this.#closeChat(),
    });
    const reopened = this.modal?.id === "chat";
    this.openModal(dialog);
    // Typed straight away with a keyboard; on a phone the field is tapped (it opens the phone's own).
    if (!reopened && this.#keyHints()) {
      this.focus(dialog.findById("chat.input"));
    }
  }

  #closeChat() {
    this.closeModal();
    this.#rebuild();
  }

  /**
   * Says a line; once it has gone the dialog closes, so the board shows it by the seat.
   * @param {string} text
   */
  async #sendChat(text) {
    const chat = this.#chat;
    if (chat === null || this.#chatSending || text.trim().length === 0) {
      return;
    }
    this.#chatSending = true;
    this.#chatNotice = null;
    this.#refreshChat();
    const sent = await chat.say(text);
    this.#chatSending = false;
    if (sent.ok) {
      this.#chatDraft = "";
      if (this.modal?.id === "chat") {
        this.#closeChat();
      }
      return;
    }
    this.#chatNotice = { text: CHAT_REFUSALS[sent.error.code] ?? sent.error.message, error: true };
    this.#refreshChat();
  }

  /** The dialog again, as things now stand, if it is open. */
  #refreshChat() {
    if (this.modal?.id === "chat") {
      this.#showChat();
    }
    this.services.requestRender();
  }

  /** The sound settings this board opens, if the game has sound. */
  get audio() {
    return this.#audio;
  }

  /** @param {number} dtMs */
  update(dtMs) {
    const inputChanged = super.update(dtMs);
    const tossChanged = this.#advanceCoinFlip(dtMs) || this.#advanceWheelSpin(dtMs);
    const presented = this.#presenter.update(dtMs);
    // Heard before the next beat is shown: a spell strikes, then what it did lands.
    this.#soundscape?.follow({ presenter: this.#presenter, toss: this.#coinFlip, wheel: this.#coinFlip === null ? this.#wheelSpin : null, ending: this.#ending });
    const caughtUp = this.#showNextStep();
    const overlays = this.#advanceOverlays(dtMs);
    this.#elapsedMs += dtMs;
    const pulsing = ["coach.focus", "help.headline", "help.pointers", "gameOver.duel"].some((id) => this.root.findById(id) !== null);
    const changed = presented || caughtUp || overlays || inputChanged || tossChanged || pulsing || this.#tickClock();
    this.#maybeShowGameOver();
    if (this.isBusy !== this.#builtBusy || this.#showsLesson !== this.#builtLesson) {
      this.#rebuild();
      return true;
    }
    return changed;
  }

  /**
   * What plays over the board: the end of the match, and the character's line.
   * @param {number} dtMs
   * @returns {boolean} whether either needs drawing again
   */
  #advanceOverlays(dtMs) {
    const ending = this.#ending?.update(dtMs) ?? false;
    const speaking = this.#speech.update(dtMs, this.isTossing);
    const answering = this.#ownSpeech.update(dtMs, this.isTossing);
    const commenting = this.#comments.update(dtMs, this.isTossing);
    return ending || speaking || answering || commenting;
  }

  /** True while moves are held back: the toss, the board playing out what happened, or a move awaiting the server. */
  get isBusy() {
    return this.isTossing || this.#submitting || this.#backlog.length > 0 || this.#presenter.isBusy || this.isEnding;
  }

  /** True while the end of the match is being played out, before the result is offered. */
  get isEnding() {
    return this.#ending !== null && !this.#ending.isDone;
  }

  /**
   * Whether the board may move on to `step`, with no coin in the air: to the
   * next beat of an update once what the last one announced has struck, to
   * the next update once nothing is left to play out from the last one.
   * @param {Step} step
   */
  #readyFor(step) {
    if (this.isTossing || this.#coach?.holdsBoard === true) {
      return false;
    }
    return step.chained ? this.#presenter.hasStruck : !this.#presenter.isBusy;
  }

  /**
   * Shows the oldest waiting beat once the board is ready for it.
   * @returns {boolean} whether one was shown
   */
  #showNextStep() {
    const next = this.#backlog[0];
    if (next === undefined || !this.#readyFor(next)) {
      return false;
    }
    this.#backlog.shift();
    this.#show(next, true);
    return true;
  }

  /** True while the opening is being played: the coin toss, then the Chaos Wheel. */
  get isTossing() {
    return this.#coinFlip !== null || this.#wheelSpin !== null;
  }

  /**
   * Moves the toss on; once it is over, lifts it off the board and lets the match begin.
   * @param {number} dtMs
   * @returns {boolean} whether a render is needed
   */
  #advanceCoinFlip(dtMs) {
    const flip = this.#coinFlip;
    if (flip === null) {
      return false;
    }
    const changed = flip.update(dtMs);
    if (!flip.isDone) {
      return changed;
    }
    this.#coinFlip = null;
    this.#rebuild();
    if (this.#wheelSpin === null) {
      this.#begin();
    }
    return true;
  }

  /**
   * Moves the wheel on once the coin has landed; once it is over, lifts it off the board and lets the match begin.
   * @param {number} dtMs
   * @returns {boolean} whether a render is needed
   */
  #advanceWheelSpin(dtMs) {
    const spin = this.#wheelSpin;
    if (spin === null || this.#coinFlip !== null) {
      return false;
    }
    const changed = spin.update(dtMs);
    if (!spin.isDone) {
      return changed;
    }
    this.#wheelSpin = null;
    this.#rebuild();
    this.#begin();
    return true;
  }

  /** Starts a local match that waited for its toss; online games are already running. */
  #begin() {
    const begun = this.#session?.begin();
    if (begun !== undefined && !begun.ok) {
      this.services.logger.error("match start failed", begun.error);
    }
  }

  /**
   * Whether the clock's displayed second changed since the last frame, so
   * the ticking dial redraws roughly once a second instead of every frame.
   */
  #tickClock() {
    const deadline = this.#clockView()?.deadline ?? null;
    const second = deadline === null ? null : Math.ceil(Math.max(0, deadline - this.#now()) / 1000);
    const changed = second !== this.#clockSecondShown;
    this.#clockSecondShown = second;
    if (changed) {
      this.#soundscape?.tick(second, !this.#spectating && this.#clockView()?.activeSeat === this.#playerId);
    }
    return changed;
  }

  /** The decision clock to show, or null when there is none (offline play, or the match is over). */
  #clockView() {
    if (this.#snapshot === null || this.#snapshot.isOver) {
      return null;
    }
    return this.#session?.clock ?? null;
  }

  /** @param {CanvasRenderingContext2D} context */
  render(context) {
    const { theme, viewport } = this.services;
    drawTableBackdrop(context, theme, viewport.bounds);
    const shake = this.#ending?.shake ?? { x: 0, y: 0 };
    if (shake.x === 0 && shake.y === 0) {
      super.render(context);
    } else {
      context.save();
      context.translate(shake.x, shake.y);
      super.render(context);
      context.restore();
    }
    this.#paintSpeech(context);
  }

  /**
   * What is said at the table, by each speaker's seat, over the board (it
   * takes no clicks); not over a dialog, which has the player's eyes then.
   * @param {CanvasRenderingContext2D} context
   */
  #paintSpeech(context) {
    const layout = this.#layout;
    if (layout === null || this.isTossing || this.modal !== null) {
      return;
    }
    const { theme, viewport } = this.services;
    this.#speech.paint(context, theme, { seat: layout.opponent.hud, stage: viewport.safeBounds, compact: viewport.compact });
    this.#ownSpeech.paint(context, theme, { seat: layout.me.hud, stage: viewport.safeBounds, compact: viewport.compact, bottom: true });
    // Over the top half of the table, on the right: the opponent's hand is only card backs, and nobody's hand is covered.
    const { hand, battlefield } = layout.opponent;
    const top = Math.max(hand.y, viewport.safeBounds.y);
    this.#comments.paint(context, theme, { area: { x: battlefield.x, y: top, width: battlefield.width, height: layout.banner.y - top }, compact: viewport.compact });
  }

  /** @param {import("../../input/InputManager.js").KeyInput} input */
  onKey(input) {
    if (this.isTossing) {
      return;
    }
    if (input.type !== "keydown" || this.modal !== null || !this.#onShortcut(input.key)) {
      super.onKey(input);
    }
  }

  /**
   * The board's own keys: E ends the turn, H turns the help off and on, C opens the chat.
   * @param {string} key
   * @returns {boolean} whether the key was the board's
   */
  #onShortcut(key) {
    if (isKey(key, KeyMap.END_TURN) && !this.isBusy && !this.#watching && this.#snapshot?.legalMoves?.canEndTurn === true && this.#coachAllows("endTurn")) {
      this.#soundscape?.endedTurn();
      this.#submit(endTurn(this.#playerId));
      return true;
    }
    return this.#onBoardButtonKey(key);
  }

  /**
   * The keys of the buttons beside the banner: H for the help, C for the chat.
   * @param {string} key
   * @returns {boolean} whether the key was theirs
   */
  #onBoardButtonKey(key) {
    if (isKey(key, KeyMap.HELP) && this.#offersHelp) {
      this.#help?.toggle();
      return true;
    }
    if (isKey(key, KeyMap.CHAT) && this.#offersChat) {
      this.#showChat();
      return true;
    }
    return false;
  }

  /** The board re-fits to the new screen: cards snap to their new places, an open modal stays open. */
  onResize() {
    const snapshot = this.#snapshot;
    if (this.#interaction !== null) {
      this.#interaction.confirmPlays = this.#confirmsPlays();
    }
    if (snapshot !== null && this.#layout !== null) {
      const modal = this.modal;
      this.#layout = this.#layoutFor(snapshot);
      this.#presenter.apply(snapshot, [], this.#layout, { animate: false });
      this.#rebuild();
      if (modal !== null && this.modal === null) {
        this.openModal(modal);
      }
    }
    super.onResize();
  }

  /** Escape drops the current multi-step intent when no modal is open. */
  onCancel() {
    if (this.modal !== null) {
      super.onCancel();
      return;
    }
    if (this.#interaction?.canCancel === true) {
      this.#interaction.cancel();
      this.#rebuild();
    }
  }

  /**
   * Right-click, long-press or `I` on a card shows it at full size, whether or not it is tappable.
   * @param {import("../ui/UiNode.js").UiNode} node
   */
  onSecondary(node) {
    if (node instanceof CardNode && this.modal === null) {
      this.#showInspect(node.card);
    }
  }

  get interaction() {
    return this.#interaction;
  }

  get presenter() {
    return this.#presenter;
  }

  /** @returns {GameOverSequence | null} the end of the match, once it has begun to play out */
  get ending() {
    return this.#ending;
  }

  /**
   * The board for the screen: the whole of it, clear of a notch; the compact board on a phone.
   * @param {Snapshot} snapshot
   */
  #layoutFor(snapshot) {
    const { viewport } = this.services;
    return computeBoardLayout(snapshot, this.#playerId, viewport.safeBounds, { compact: viewport.compact });
  }

  /** Whether a hand card is picked before it is played: on a phone, or whenever played by touch. */
  #confirmsPlays() {
    return this.services.viewport.compact || this.services.usingTouch?.() === true;
  }

  /** @param {import("../../application/match/MatchSession.js").SessionUpdate} update */
  #onUpdate(update) {
    if (this.#session === null) {
      return;
    }
    // Taken now: the session tells its listeners straight after each move, while its state is still the one that move led to.
    const snapshot = this.#session.snapshotFor(this.#playerId);
    const beats = splitIntoBeats(this.#taken, snapshot, this.#session.eventsFor(update.events, this.#playerId));
    this.#taken = snapshot;
    const steps = beats.map((beat, index) => Object.freeze({ ...beat, chained: index > 0 }));
    if (this.#backlog.length === 0 && this.#readyFor(steps[0])) {
      this.#show(/** @type {Step} */ (steps.shift()), true);
    }
    this.#backlog.push(...steps);
    while (this.#backlog.filter((step) => !step.chained).length > MAX_BACKLOG) {
      do {
        this.#show(/** @type {Step} */ (this.#backlog.shift()), false);
      } while (this.#backlog[0]?.chained === true);
    }
  }

  /**
   * Shows one step: re-lays out the board, feeds the presenter and rebuilds the tree.
   * @param {Step} step
   * @param {boolean} animate
   */
  #show({ snapshot, events, outcome = [] }, animate) {
    if (this.#session === null || this.#interaction === null) {
      return;
    }
    this.#snapshot = snapshot;
    this.#layout = this.#layoutFor(snapshot);
    this.#presenter.apply(snapshot, events, this.#layout, { animate, outcome });
    if (animate) {
      this.#soundscape?.beat(events, { presenter: this.#presenter, layout: this.#layout });
    }
    const entries = events.map((event) => describeEvent(event, snapshot, (player) => this.#hudName(player))).filter((entry) => entry !== null);
    this.#log = [...this.#log, ...entries].slice(-MAX_LOG_ENTRIES);
    this.#interaction.sync(snapshot);
    this.#coach?.sync(snapshot);
    this.#rebuild();
    this.#maybeShowGameOver();
  }

  /**
   * Once the blow that ended the match has played out (the opponent's last
   * cast, the killing attack), the end itself is played; the result is offered after it.
   */
  #maybeShowGameOver() {
    const snapshot = this.#snapshot;
    if (snapshot === null || !snapshot.isOver || this.#gameOverShown || this.#backlog.length > 0 || this.#presenter.isBusy) {
      return;
    }
    if (this.#ending === null) {
      this.#ending = this.#endingFor(snapshot);
      this.#rebuild();
      return;
    }
    if (this.#ending.isDone) {
      this.#gameOverShown = true;
      this.#resultSinceMs = this.#elapsedMs;
      // The board now offers the result again (See result), for when it is closed to look at the table.
      this.#rebuild();
      this.#showGameOver(snapshot);
    }
  }

  /**
   * How this match ends on screen: whose crystal breaks (nobody's when it was
   * conceded), and the outcome as the viewer sees it.
   * @param {Snapshot} snapshot
   */
  #endingFor(snapshot) {
    const layout = /** @type {import("../board/BoardLayout.js").BoardLayout} */ (this.#layout);
    const conceded = snapshot.endReason === GameEndReason.CONCEDE;
    const crystals = conceded
      ? []
      : snapshot.players.filter((player) => player.life <= 0).flatMap((player) => {
          const seat = [layout.me, layout.opponent].find((candidate) => candidate.id === player.id);
          return seat === undefined ? [] : [lifeCrystalCentre(seat.hud)];
        });
    return new GameOverSequence({ mood: moodFor(snapshot, this.#viewer()), title: outcomeFor(snapshot, this.#viewer()), subtitle: `${finishFor(snapshot)} · Turn ${snapshot.turnNumber}`, crystals, animation: this.services.theme.animation });
  }

  /**
   * A local session answers at once; an online one when the server acknowledges.
   * @param {Readonly<Record<string, unknown>>} command
   */
  #submit(command) {
    if (this.#watching) {
      return;
    }
    const result = this.#session?.submit(command);
    if (result instanceof Promise) {
      this.#submitting = true;
      this.#rebuild();
      result.then((settled) => {
        this.#submitting = false;
        this.#onSubmitted(settled);
        this.#rebuild();
      });
    } else if (result !== undefined) {
      this.#onSubmitted(result);
    }
  }

  /** @param {import("@magic8/engine/shared/Result.js").Result<unknown>} result */
  #onSubmitted(result) {
    if (!result.ok) {
      this.#soundscape?.rejected();
      this.#log = [...this.#log, { text: `Rejected: ${result.error.message}`, kind: LogKind.REJECTED }].slice(-MAX_LOG_ENTRIES);
      this.#interaction?.cancel();
      this.#rebuild();
    }
  }

  /** @param {string} id card instance or player id */
  #tap(id) {
    if (this.isBusy || this.#watching || this.#coach?.allowsTap(id) === false) {
      return;
    }
    const command = this.#interaction?.tap(id) ?? null;
    if (command !== null) {
      this.#submit(command);
      return;
    }
    this.#rebuild();
  }

  #rebuild() {
    const snapshot = this.#snapshot;
    const layout = this.#layout;
    const interaction = this.#interaction;
    if (snapshot === null || layout === null || interaction === null) {
      return;
    }
    this.#builtBusy = this.isBusy;
    this.#builtLesson = this.#showsLesson;
    const focusedId = this.focusedNode?.id ?? "";
    const reopen = this.modal?.id ?? null;
    this.closeModal();
    this.root.clear();
    this.root.add(this.#boardFor(snapshot, layout));
    this.root.add(new ClockNode({ x: layout.clock.x, y: layout.clock.y, size: layout.clock.width, clock: () => this.#clockView(), now: this.#now }));
    this.#buildPlayers(snapshot, layout, interaction);
    this.#buildCards(snapshot, layout, interaction);
    this.#buildPicked(snapshot, layout, interaction);
    // Under what the board announces ("Your turn", a cast): the help waits its turn to be read.
    this.#buildHelpHeadline(snapshot, layout);
    this.#buildChatButton(layout);
    this.root.add(new EffectsNode({ presenter: this.#presenter, layout, blocks: allBlocks(snapshot, interaction), turnLabel: (playerId) => this.#turnLabel(snapshot, playerId) }));
    this.#buildSidebar(snapshot, layout, interaction);
    this.#buildLog(layout, snapshot);
    this.#buildHelpPointers(snapshot, layout, interaction);
    this.#buildCoach(snapshot, layout, interaction);
    this.#buildCoinToss(snapshot);
    this.#buildWheelSpin();
    this.#buildEnding(layout);
    this.#reopen(reopen, snapshot);
    const scope = this.modal ?? this.root;
    const fallback = this.modal === null ? this.root.findById("coach.next") : this.modal.focusableNodes()[0] ?? null;
    this.focus(scope.findById(focusedId) ?? fallback);
    this.services.requestRender();
  }

  /**
   * Opens again, over the rebuilt board, the dialogs that outlive a rebuild:
   * the result, the sound settings and the chat (they stay open while the opponent plays on).
   * @param {string | null} modalId the dialog open before the rebuild
   * @param {Snapshot} snapshot
   */
  #reopen(modalId, snapshot) {
    if (modalId === "gameOver") {
      this.#showGameOver(snapshot);
    } else if (modalId === "audio") {
      this.#showAudioSettings();
    } else if (modalId === "chat") {
      this.#showChat();
    }
  }

  /**
   * The table itself; while the coin is tossed its banner and lit seat keep the result to themselves.
   * @param {Snapshot} snapshot
   * @param {import("../board/BoardLayout.js").BoardLayout} layout
   */
  #boardFor(snapshot, layout) {
    if (this.isTossing) {
      return new BoardNode({ layout, banner: TOSS_BANNER, activePlayerId: null });
    }
    // The tutorial's line, or the help's headline, takes the banner's place (turn and phase stay in the side panel).
    const banner = this.#coachLine() === null && this.#helpHeadline(snapshot) === null ? bannerFor(snapshot, this.#viewer()) : "";
    return new BoardNode({ layout, banner, activePlayerId: activeSeatFor(snapshot) });
  }

  /**
   * The tutorial task's line over the middle of the table, if one is shown
   * there: not while a card is held up to be read (it covers the middle of
   * the table; the line stays in the side panel).
   */
  #coachLine() {
    const interaction = this.#interaction;
    if (this.#coach === null || interaction === null || interaction.pickedCardId !== null || this.isTossing || this.isEnding) {
      return null;
    }
    return this.#coach.hintFor(coachIntent(interaction));
  }

  /**
   * @param {Snapshot} snapshot
   * @param {import("../board/BoardLayout.js").BoardLayout} layout
   * @param {MatchInteraction} interaction
   */
  #buildPlayers(snapshot, layout, interaction) {
    for (const seat of [layout.opponent, layout.me]) {
      const player = snapshot.players.find((candidate) => candidate.id === seat.id);
      if (player === undefined) {
        continue;
      }
      this.root.add(new PlayerNode({ player, rect: seat.hud, isMe: !this.#spectating && seat === layout.me, isActive: !this.isTossing && snapshot.activePlayerId === player.id, highlight: this.#highlightFor(interaction, player.id), onTap: (id) => this.#tap(id), lifeKick: () => this.#presenter.lifeKickFor(player.id), avatar: this.#accountOf(player.id), name: this.#hudName(player) }));
    }
  }

  /**
   * Opponent battlefield, my battlefield, then my hand, so hand cards draw on top when they overlap.
   * @param {Snapshot} snapshot
   * @param {import("../board/BoardLayout.js").BoardLayout} layout
   * @param {MatchInteraction} interaction
   */
  #buildCards(snapshot, layout, interaction) {
    const opponent = snapshot.players.find((player) => player.id === layout.opponent.id);
    const me = snapshot.players.find((player) => player.id === layout.me.id);
    const cards = [...(opponent?.battlefield ?? []), ...(me?.battlefield ?? []), ...(me?.hand ?? [])];
    for (const card of cards) {
      const visual = this.#presenter.visualFor(card.instanceId);
      const slot = layout.cards[card.instanceId];
      if (visual === null || slot === undefined) {
        continue;
      }
      const highlight = this.#highlightFor(interaction, card.instanceId);
      this.root.add(new CardNode({ card, visual, slot, highlight, enabled: highlight !== null && highlight !== Highlight.ATTACKING, onTap: (id) => this.#tap(id), profile: boardFaceProfile(layout.face) }));
    }
  }

  /**
   * The hand card picked to be played, held up to be read until it is confirmed or put back.
   * @param {Snapshot} snapshot
   * @param {import("../board/BoardLayout.js").BoardLayout} layout
   * @param {MatchInteraction} interaction
   */
  #buildPicked(snapshot, layout, interaction) {
    const pickedId = interaction.pickedCardId;
    const card = pickedId === null ? undefined : snapshot.players.find((player) => player.id === layout.me.id)?.hand?.find((candidate) => candidate.instanceId === pickedId);
    if (card !== undefined && !this.isBusy) {
      this.root.add(new PickedCardNode({ card, layout }));
    }
  }

  /**
   * How a card or seat is marked. While moves are held back, the marks that
   * invite a tap (playable, targetable) are dropped — the table goes quiet
   * until it can be played again; those that describe the board stay.
   * @param {MatchInteraction} interaction
   * @param {string} id
   */
  #highlightFor(interaction, id) {
    const highlight = interaction.highlightFor(id);
    const quiet = this.isBusy || this.#coach?.allowsTap(id) === false;
    return quiet && INVITING.has(highlight ?? "") ? null : highlight;
  }

  /**
   * The sidebar's heading: the turn and its phase, or once the match is over just that.
   * @param {Panel} panel
   * @param {Snapshot} snapshot
   * @param {{ metrics: { inset: number, titleHeight: number, phaseHeight: number }, width: number, compact: boolean }} where
   */
  #sidebarHeading(panel, snapshot, { metrics, width, compact }) {
    if (snapshot.isOver) {
      panel.add(new Label({ x: metrics.inset, y: metrics.inset, width, height: metrics.titleHeight, text: "Match over", size: compact ? "body" : "heading", weight: "bold", colorKey: "accentLight", align: "left", fit: true }));
      return;
    }
    panel.add(new Label({ x: metrics.inset, y: metrics.inset, width, height: metrics.titleHeight, text: `Turn ${snapshot.turnNumber}`, size: "heading", weight: "bold", colorKey: "accentLight", align: "left", fit: true }));
    panel.add(new Label({ x: metrics.inset, y: metrics.inset + metrics.titleHeight, width, height: metrics.phaseHeight, text: phaseName(snapshot.phase), size: "small", colorKey: "textMuted", align: "left", fit: true }));
  }

  /**
   * @param {Snapshot} snapshot
   * @param {import("../board/BoardLayout.js").BoardLayout} layout
   * @param {MatchInteraction} interaction
   */
  #buildSidebar(snapshot, layout, interaction) {
    const { sidebar } = layout;
    const metrics = layout.compact ? COMPACT_SIDEBAR : SIDEBAR;
    const panel = this.root.add(new Panel({ id: "sidebar", ...sidebar, textured: true }));
    const width = sidebar.width - 2 * metrics.inset;
    this.#sidebarHeading(panel, snapshot, { metrics, width, compact: layout.compact });
    const prompt = this.#promptFor(snapshot, interaction);
    const promptArea = { id: "prompt", x: metrics.inset, y: metrics.promptTop, width, height: metrics.promptHeight, text: prompt, size: /** @type {const} */ ("small"), colorKey: "accent" };
    // The tutorial's lines name cards and buttons in colour.
    panel.add(this.#coach === null ? new TextBlock(promptArea) : new RichTextBlock({ ...promptArea, colorKey: "text" }));
    const specs = this.#sidebarButtons(snapshot, interaction).filter((spec) => spec.visible);
    // The compact column keeps leaving for its footer, beside the log.
    const footer = layout.compact ? specs.filter((spec) => spec.id === "leave") : [];
    let y = metrics.buttonsTop;
    for (const spec of specs.filter((candidate) => !footer.includes(candidate))) {
      const held = spec.plays ? this.isBusy : this.isTossing;
      panel.add(new Button({ id: spec.id, x: metrics.inset, y, width, height: metrics.buttonHeight, text: spec.text, enabled: spec.enabled && !held, variant: spec.variant, keepPlate: true, onActivate: spec.onActivate, ...(spec.cue === undefined ? {} : { cue: spec.cue }) }));
      y += metrics.buttonHeight + metrics.gap;
    }
    if (layout.compact) {
      this.#buildFooter(panel, footer, { width, height: sidebar.height, metrics: COMPACT_SIDEBAR });
    }
  }

  /**
   * The compact column's last row: the battle log, and leaving the match.
   * @param {Panel} panel
   * @param {{ id: string, text: string, shortText?: string, enabled: boolean, variant: import("../ui/Button.js").ButtonVariant, onActivate: () => void }[]} leave the leave button's spec, when shown
   * @param {{ width: number, height: number, metrics: typeof COMPACT_SIDEBAR }} column its inner width, its height, and its metrics
   */
  #buildFooter(panel, leave, { width, height, metrics }) {
    const footerY = height - metrics.inset - metrics.footerHeight;
    const { logWidth } = metrics;
    panel.add(new Button({ id: "log.open", x: metrics.inset, y: footerY, width: logWidth, height: metrics.footerHeight, text: "Log", textSize: "small", onActivate: () => this.#showLog() }));
    for (const spec of leave) {
      panel.add(new Button({ id: spec.id, x: metrics.inset + logWidth + metrics.gap, y: footerY, width: width - logWidth - metrics.gap, height: metrics.footerHeight, text: spec.shortText ?? spec.text, enabled: spec.enabled && !this.isTossing, variant: spec.variant, textSize: "small", onActivate: spec.onActivate }));
    }
  }

  /**
   * @param {Snapshot} snapshot
   * @param {MatchInteraction} interaction
   */
  #promptFor(snapshot, interaction) {
    if (this.isTossing) {
      return this.#coinFlip === null ? "Spinning the Chaos Wheel…" : "Tossing a coin for the first turn…";
    }
    if (this.#spectating || this.#watching) {
      const players = snapshot.players.map((player) => this.#displayName(snapshot, player.id)).join(" vs ");
      return this.#pace === null ? `Watching ${players}` : `Replay of ${players}: the AI plays both decks. How fast:`;
    }
    const coach = this.#coach;
    if ((coach?.lesson ?? null) !== null) {
      return "Read the tip, then press [Next].";
    }
    return coach?.hintFor(coachIntent(interaction)) ?? interaction.prompt;
  }

  /** True while the coach's lesson is on the board: it waits for the board to finish what it was showing. */
  get #showsLesson() {
    return (this.#coach?.lesson ?? null) !== null && !this.#presenter.isBusy && !this.isTossing && !this.isEnding;
  }

  /** @param {string} buttonId a side panel button that makes a move */
  #coachAllows(buttonId) {
    return this.#coach?.allowsButton(buttonId) ?? true;
  }

  /**
   * What the confirm button would send, as the coach checks it.
   * @param {MatchInteraction} interaction
   */
  #coachAllowsConfirm(interaction) {
    return this.#coach?.allowsConfirm(coachIntent(interaction)) ?? true;
  }

  /**
   * The tutorial on the board. A lesson: the table dimmed round what it is
   * about, its card clear of it, and arrows from the card to it. A task: its
   * line over the middle of the table, and arrows from there to what to tap
   * or press (once the board has played out what happened).
   * @param {Snapshot} snapshot
   * @param {import("../board/BoardLayout.js").BoardLayout} layout
   * @param {MatchInteraction} interaction
   */
  #buildCoach(snapshot, layout, interaction) {
    const coach = this.#coach;
    if (coach === null || this.isTossing || this.isEnding) {
      return;
    }
    const intent = coachIntent(interaction);
    const focus = coach.focusFor(intent);
    const targets = focus.map((target) => this.#focusRects(snapshot, layout, target));
    const rects = targets.flat();
    const lesson = coach.lesson;
    const clock = () => this.#elapsedMs;
    if (lesson !== null) {
      if (!this.#showsLesson) {
        return;
      }
      this.root.add(new CoachSpotlight({ area: this.services.viewport.bounds, holes: rects }));
      // A gem is kept in sight with the whole card it is on.
      const avoid = focus.flatMap((target, index) => (GEMS.has(target.split(":")[0]) ? BOARD_FOCUS.card(snapshot, layout, target.split(":")[1]) : targets[index]));
      const card = this.root.add(buildCoachCard({ lesson, layout, avoid, onNext: () => this.#nextLesson() }));
      this.root.add(new CoachFocus({ targets, origin: centreOf(card.bounds), clock, compact: layout.compact }));
      return;
    }
    // The arrows start under the line, so it is drawn over them.
    if (!this.isBusy && rects.length > 0) {
      const { banner } = layout;
      const keepClear = { x: banner.x, y: banner.y + banner.height / 2 - HINT_ROOM / 2, width: banner.width, height: HINT_ROOM };
      this.root.add(new CoachFocus({ targets, room: { column: banner, bounds: layout, keepClear }, clock, compact: layout.compact }));
    }
    const line = this.#coachLine();
    if (line !== null) {
      this.root.add(new CoachHint({ text: line, layout }));
    }
  }

  /** Whether this board offers the help: to a player (not a spectator), outside the tutorial, in a game that has it. */
  get #offersHelp() {
    return this.#help !== undefined && this.#coach === null && !this.#spectating;
  }

  /**
   * What the help shouts now, if it is on and the player has a move to make; null otherwise.
   * @param {Snapshot} snapshot
   */
  #helpNow(snapshot) {
    const interaction = this.#interaction;
    if (!this.#offersHelp || this.#help?.enabled !== true || interaction === null || this.isTossing || this.isEnding) {
      return null;
    }
    return helpFor({ snapshot, playerId: this.#playerId, intent: coachIntent(interaction) });
  }

  /**
   * The help's headline, if one is shown over the table: not while a card is
   * held up to be read (it covers the middle of the table).
   * @param {Snapshot} snapshot
   */
  #helpHeadline(snapshot) {
    return this.#interaction?.pickedCardId === null ? this.#helpNow(snapshot) : null;
  }

  /**
   * The help's button in the banner's left margin and, while it is on, its
   * headline over the middle of the table, clear of the button and of the clock.
   * @param {Snapshot} snapshot
   * @param {import("../board/BoardLayout.js").BoardLayout} layout
   */
  #buildHelpHeadline(snapshot, layout) {
    const settings = this.#help;
    if (!this.#offersHelp || settings === undefined) {
      return;
    }
    this.root.add(new Button({ id: "help", ...layout.help, text: "?", textSize: layout.compact ? "small" : "body", variant: settings.enabled ? "primary" : "secondary", enabled: !this.isTossing, onActivate: () => settings.toggle() }));
    const help = this.#helpHeadline(snapshot);
    if (help !== null) {
      const { banner, clock } = layout;
      const buttons = this.#offersChat ? this.#chatButtonArea(layout) : layout.help;
      const side = Math.max(buttons.x + buttons.width - banner.x, banner.x + banner.width - clock.x) + HELP_GAP;
      const area = { x: banner.x + side, y: banner.y, width: banner.width - 2 * side, height: banner.height };
      this.root.add(new HelpHeadline({ text: help.headline, tone: help.tone, area, compact: layout.compact, clock: () => this.#elapsedMs }));
    }
  }

  /**
   * While the help is on and the board has played out what happened, a ring,
   * a bouncing arrow and a label on everything that can be used now: the
   * cards and portraits that answer a tap (labelled with what the tap does),
   * and every side panel button that can be pressed (labelled with what it does).
   * @param {Snapshot} snapshot
   * @param {import("../board/BoardLayout.js").BoardLayout} layout
   * @param {MatchInteraction} interaction
   */
  #buildHelpPointers(snapshot, layout, interaction) {
    const help = this.#helpNow(snapshot);
    if (help === null || this.isBusy) {
      return;
    }
    // A card held up to be read covers the table: only the buttons are pointed at then.
    const tappable = interaction.pickedCardId === null ? this.#tappablePointers(snapshot, layout, interaction, help.marks) : [];
    // Every button that can be pressed now: the help says what each does.
    const buttons = help.buttons.flatMap(({ id, label, primary }) => {
      const node = this.root.findById(id);
      return node instanceof Button && node.isEffectivelyEnabled ? [{ area: node.bounds, label, from: /** @type {const} */ ("left"), primary }] : [];
    });
    const pointers = [...tappable, ...buttons];
    if (pointers.length > 0) {
      this.root.add(new HelpPointers({ pointers, tone: help.tone, bounds: layout, compact: layout.compact, clock: () => this.#elapsedMs }));
    }
  }

  /**
   * The cards and portraits that answer a tap now, each with the label of
   * what the tap does: the arrows come at the portraits from the table, at
   * the player's creatures from below (the side of their hand), at the rest from above.
   * @param {Snapshot} snapshot
   * @param {import("../board/BoardLayout.js").BoardLayout} layout
   * @param {MatchInteraction} interaction
   * @param {import("../../application/help/matchHelp.js").MatchHelp["marks"]} marks
   * @returns {import("../board/HelpOverlay.js").Pointer[]}
   */
  #tappablePointers(snapshot, layout, interaction, marks) {
    const labelFor = (/** @type {string} */ id) => {
      const highlight = this.#highlightFor(interaction, id);
      if (highlight === Highlight.PLAYABLE) {
        return marks.playable;
      }
      return highlight === Highlight.TARGETABLE ? marks.targetable : null;
    };
    const pointers = [];
    for (const seat of [layout.opponent, layout.me]) {
      const label = labelFor(seat.id);
      if (label !== null) {
        pointers.push({ area: seat.hud, label, from: /** @type {const} */ ("right") });
      }
    }
    const me = snapshot.players.find((player) => player.id === layout.me.id);
    const opponent = snapshot.players.find((player) => player.id === layout.opponent.id);
    // Each row of cards on its own: a full one overlaps, and its pointers merge.
    const rows = /** @type {const} */ ([[opponent?.battlefield, "above"], [me?.battlefield, "below"], [me?.hand, "above"]]);
    for (const [cards, from] of rows) {
      const row = (cards ?? []).flatMap(({ instanceId }) => (layout.cards[instanceId] === undefined ? [] : [{ area: layout.cards[instanceId], label: labelFor(instanceId) }]));
      pointers.push(...rowPointers(row, from));
    }
    return pointers;
  }

  /**
   * Where a coach's focus target is on the board (see TutorialCoach's
   * FocusTarget): none when it is not there.
   * @param {Snapshot} snapshot
   * @param {import("../board/BoardLayout.js").BoardLayout} layout
   * @param {string} target
   * @returns {import("@magic8/engine/shared/geometry.js").Rect[]}
   */
  #focusRects(snapshot, layout, target) {
    const [kind, id] = target.split(":");
    if (kind === "button") {
      const button = this.root.findById(id);
      return button === null ? [] : [button.bounds];
    }
    return BOARD_FOCUS[kind]?.(snapshot, layout, id) ?? [];
  }

  /** The lesson is read: the board takes up what it held back. */
  #nextLesson() {
    const coach = this.#coach;
    if (coach === null || !coach.next()) {
      return;
    }
    if (this.#snapshot !== null) {
      coach.sync(this.#snapshot);
    }
    this.#rebuild();
  }

  /** The Chaos Wheel over everything else, once the coin has landed and while it turns. */
  #buildWheelSpin() {
    const spin = this.#wheelSpin;
    if (spin === null || this.#coinFlip !== null) {
      return;
    }
    const { viewport } = this.services;
    this.root.add(new ChaosWheelNode({ spin, ...viewport.bounds, stage: viewport.safeBounds }));
  }

  /**
   * The toss over everything else, while it lasts.
   * @param {Snapshot} snapshot
   */
  #buildCoinToss(snapshot) {
    const flip = this.#coinFlip;
    if (flip === null) {
      return;
    }
    const { viewport } = this.services;
    const viewerId = this.#spectating ? null : this.#playerId;
    this.root.add(new CoinTossNode({ flip, ...viewport.bounds, stage: viewport.safeBounds, viewerId, nameOf: (playerId) => this.#displayName(snapshot, playerId), accountOf: (playerId) => this.#accountOf(playerId) }));
  }

  /**
   * The STEEM account playing a seat, whose profile picture the HUD, the toss and the result show:
   * every seat online, the signed-in player against the AI; null for none (the AI, a player not signed in).
   * @param {string} playerId
   */
  #accountOf(playerId) {
    return this.#session?.accountOf(playerId) ?? null;
  }

  /**
   * The end of the match over everything else, once it has begun.
   * @param {import("../board/BoardLayout.js").BoardLayout} layout
   */
  #buildEnding(layout) {
    if (this.#ending !== null) {
      this.root.add(new GameOverNode({ sequence: this.#ending, x: layout.x, y: layout.y, width: layout.width, height: layout.height, centreY: layout.banner.y + layout.banner.height / 2 }));
    }
  }

  /**
   * What the banner of a new turn says: the viewer's own turn, or whose it is.
   * @param {Snapshot} snapshot
   * @param {string} playerId
   * @returns {import("../board/EffectsNode.js").TurnLabel}
   */
  #turnLabel(snapshot, playerId) {
    const mine = !this.#spectating && playerId === this.#playerId;
    return Object.freeze({ text: mine ? "Your turn" : `${this.#displayName(snapshot, playerId)}'s turn`, mine });
  }

  /**
   * What a seat's HUD says: its name, or a daily challenge's character's own name.
   * @param {{ id: string, name: string }} player
   */
  #hudName(player) {
    const account = this.#accountOf(player.id);
    return (account === null ? null : this.#characterName(account)) ?? player.name;
  }

  /**
   * A player as the toss and the result name them: @account for a STEEM account, a daily challenge's character by its
   * name, else the seat's name (the AI, a player not signed in).
   * @param {Snapshot} snapshot
   * @param {string} playerId
   */
  #displayName(snapshot, playerId) {
    const account = this.#accountOf(playerId);
    if (account === null) {
      return snapshot.players.find((player) => player.id === playerId)?.name ?? "?";
    }
    return this.#characterName(account) ?? `@${account}`;
  }

  /**
   * @param {Snapshot} snapshot
   * @param {MatchInteraction} interaction
   * @returns {{ id: string, text: string, shortText?: string, visible: boolean, enabled: boolean, plays: boolean, variant: import("../ui/Button.js").ButtonVariant, onActivate: () => void, cue?: string }[]}
   *   `plays`: the button makes a move, so it waits while moves are held back; `shortText`: its label in a compact column's footer; `cue`: its sound, when not its variant's
   */
  #sidebarButtons(snapshot, interaction) {
    const moves = snapshot.legalMoves;
    const busy = interaction.mode === InteractionMode.TARGETING;
    const confirmLabel = interaction.confirmLabel;
    const playing = !snapshot.isOver && !this.#spectating;
    if (this.#spectating || this.#watching) {
      return [...this.#speedButtons(), this.#resultButton(snapshot), { id: "leave", text: "Leave", visible: true, enabled: true, plays: false, variant: "secondary", onActivate: () => this.#leave(this.#againScene) }];
    }
    return [
      this.#resultButton(snapshot),
      { id: "confirm", text: confirmLabel ?? "", visible: confirmLabel !== null, enabled: this.#coachAllowsConfirm(interaction), plays: true, variant: "primary", onActivate: () => this.#confirm() },
      { id: "cancel", text: "Cancel", visible: interaction.canCancel, enabled: true, plays: false, variant: "secondary", onActivate: () => this.onCancel() },
      { id: "endPhase", text: "End phase", visible: playing, enabled: moves?.canEndPhase === true && !busy && this.#coachAllows("endPhase"), plays: true, variant: "secondary", onActivate: () => this.#submit(endPhase(this.#playerId)) },
      { id: "endTurn", text: this.#keyHints() ? "End turn (E)" : "End turn", visible: playing, enabled: moves?.canEndTurn === true && !busy && this.#coachAllows("endTurn"), plays: true, variant: "primary", cue: SoundCue.TURN_END, onActivate: () => this.#submit(endTurn(this.#playerId)) },
      this.#leaveButton(snapshot),
    ];
  }

  /**
   * Once the match is over and its result was offered: the result again (closed by a click outside it, to look at the board).
   * @param {Snapshot} snapshot
   */
  #resultButton(snapshot) {
    return { id: "result", text: "See result", shortText: "Result", visible: snapshot.isOver && this.#gameOverShown, enabled: true, plays: false, variant: /** @type {const} */ ("primary"), onActivate: () => this.#showGameOver(snapshot) };
  }

  /** A replay's speeds, the one it plays at lit; none for a game that is not a replay. */
  #speedButtons() {
    const pace = this.#pace;
    if (pace === null) {
      return [];
    }
    return REPLAY_SPEEDS.map((speed) => ({
      id: `speed.${speed}`,
      text: SPEED_TEXT[speed],
      visible: true,
      enabled: true,
      plays: false,
      variant: /** @type {import("../ui/Button.js").ButtonVariant} */ (speed === pace.speed ? "primary" : "secondary"),
      onActivate: () => {
        pace.setSpeed(speed);
        this.#rebuild();
      },
    }));
  }

  /**
   * Conceding, or once the match is over going back Home; the tutorial is simply left.
   * @param {Snapshot} snapshot
   */
  #leaveButton(snapshot) {
    const base = { id: "leave", visible: true, enabled: true, plays: false };
    if (snapshot.isOver) {
      return { ...base, text: "Back to Home", shortText: "Home", variant: /** @type {const} */ ("secondary"), onActivate: () => this.#leave(SceneId.HOME) };
    }
    if (this.#coach !== null) {
      return { ...base, text: "Leave tutorial", shortText: "Leave", variant: /** @type {const} */ ("secondary"), onActivate: () => this.#confirmLeaveTutorial() };
    }
    return { ...base, text: "Concede", shortText: "Concede", variant: /** @type {const} */ ("danger"), onActivate: () => this.#confirmConcede() };
  }

  /** Keyboard shortcuts are worth naming only to someone with a keyboard at hand. */
  #keyHints() {
    return !this.services.viewport.compact && this.services.usingTouch?.() !== true;
  }

  /**
   * @param {import("../board/BoardLayout.js").BoardLayout} layout
   * @param {Snapshot} snapshot
   */
  #buildLog(layout, snapshot) {
    const { log } = layout;
    if (log === null) {
      return;
    }
    const panel = this.root.add(new Panel({ id: "log", ...log, textured: true }));
    const width = log.width - 2 * LOG.inset;
    const audio = this.#audio;
    const soundWidth = audio === undefined ? 0 : SOUND_BUTTON.width;
    const rulesWidth = conditionsOf(snapshot).length === 0 ? 0 : SOUND_BUTTON.width + LOG.inset;
    panel.add(new Label({ x: LOG.inset, y: LOG.inset, width: width - soundWidth - rulesWidth, height: LOG.headerHeight, text: "Battle log", size: "small", weight: "bold", colorKey: "accent", align: "left" }));
    const y = LOG.inset + (LOG.headerHeight - SOUND_BUTTON.height) / 2;
    if (rulesWidth > 0) {
      panel.add(new Button({ id: "rules", x: LOG.inset + width - soundWidth - rulesWidth, y, width: SOUND_BUTTON.width, height: SOUND_BUTTON.height, text: "Rules", textSize: "small", variant: "primary", onActivate: () => this.#showRules(snapshot) }));
    }
    if (audio !== undefined) {
      panel.add(new Button({ id: "sound", x: LOG.inset + width - soundWidth, y, width: soundWidth, height: SOUND_BUTTON.height, text: soundLabel(audio.settings), textSize: "small", onActivate: () => this.#showAudioSettings() }));
    }
    const top = LOG.inset + LOG.headerHeight;
    panel.add(new BattleLogNode({ id: "log.entries", x: LOG.inset, y: top, width, height: Math.max(0, log.height - top - LOG.inset), entries: this.#log, view: this.#logScroll }));
  }

  #confirm() {
    if (this.isBusy || (this.#interaction !== null && !this.#coachAllowsConfirm(this.#interaction))) {
      return;
    }
    const command = this.#interaction?.confirm() ?? null;
    if (command !== null) {
      this.#submit(command);
      return;
    }
    // A picked card that needs a target goes on to targeting.
    this.#rebuild();
  }

  /** The battle log over the board (a compact board has no panel for it). */
  #showLog() {
    const { viewport } = this.services;
    const panelWidth = Math.min(LOG_MODAL.width, viewport.logicalWidth - 2 * LOG_MODAL.margin);
    const panelHeight = Math.min(LOG_MODAL.height, viewport.logicalHeight - 2 * LOG_MODAL.margin);
    const modal = new Modal({ id: "logModal", width: viewport.logicalWidth, height: viewport.logicalHeight, panelWidth, panelHeight, onDismiss: () => this.closeModal() });
    const { panel } = modal;
    const inset = LOG.inset + 8;
    const closeWidth = 110;
    const audio = this.#audio;
    const soundWidth = audio === undefined ? 0 : SOUND_BUTTON.dialogWidth + LOG.inset;
    const snapshot = this.#taken;
    const rulesWidth = snapshot === null || conditionsOf(snapshot).length === 0 ? 0 : SOUND_BUTTON.dialogWidth + LOG.inset;
    panel.add(new Label({ x: inset, y: inset, width: panelWidth - 2 * inset - closeWidth - soundWidth - rulesWidth, height: 36, text: "Battle log", size: "heading", weight: "bold", colorKey: "accentLight", align: "left", fit: true }));
    if (snapshot !== null && rulesWidth > 0) {
      panel.add(new Button({ id: "logModal.rules", x: panelWidth - inset - closeWidth - soundWidth - rulesWidth, y: inset, width: SOUND_BUTTON.dialogWidth, height: 40, text: "Rules", textSize: "small", variant: "primary", onActivate: () => this.#showRules(snapshot) }));
    }
    if (audio !== undefined) {
      panel.add(new Button({ id: "logModal.sound", x: panelWidth - inset - closeWidth - soundWidth, y: inset, width: SOUND_BUTTON.dialogWidth, height: 40, text: soundLabel(audio.settings), textSize: "small", onActivate: () => this.#showAudioSettings() }));
    }
    panel.add(new Button({ id: "logModal.close", x: panelWidth - inset - closeWidth, y: inset, width: closeWidth, height: 40, text: "Close", textSize: "small", onActivate: () => this.closeModal() }));
    const top = inset + 48;
    panel.add(new BattleLogNode({ id: "logModal.entries", x: inset, y: top, width: panelWidth - 2 * inset, height: panelHeight - top - inset, entries: this.#log, view: this.#logScroll }));
    this.openModal(modal);
  }

  /**
   * The rules that hold only in this game (a daily challenge's boss brings them), in words.
   * @param {Snapshot} snapshot
   */
  #showRules(snapshot) {
    const { viewport } = this.services;
    const slice = this.#wheelSlice();
    const described = conditionsOf(snapshot).map((condition) => describeCondition(condition, { viewerId: this.#spectating ? null : this.#playerId, nameOf: (playerId) => this.#displayName(snapshot, playerId) }));
    const lines = slice === null ? described : [`Chaos Wheel: ${slice.name}`, ...described];
    const panelWidth = Math.min(LOG_MODAL.width, viewport.logicalWidth - 2 * LOG_MODAL.margin);
    const panelHeight = Math.min(LOG_MODAL.height, viewport.logicalHeight - 2 * LOG_MODAL.margin);
    const modal = new Modal({ id: "rules", width: viewport.logicalWidth, height: viewport.logicalHeight, panelWidth, panelHeight, onDismiss: () => this.closeModal() });
    const { panel } = modal;
    const inset = LOG.inset + 8;
    const closeWidth = 110;
    panel.add(new Label({ x: inset, y: inset, width: panelWidth - 2 * inset - closeWidth, height: 36, text: "Rules of this game", size: "heading", weight: "bold", colorKey: "accentLight", align: "left", fit: true }));
    const close = panel.add(new Button({ id: "rules.close", x: panelWidth - inset - closeWidth, y: inset, width: closeWidth, height: 40, text: "Close", textSize: "small", onActivate: () => this.closeModal() }));
    const top = inset + 52;
    const lineHeight = Math.min(RULE_LINE_HEIGHT, (panelHeight - top - inset) / Math.max(1, lines.length));
    lines.forEach((line, index) => panel.add(new TextBlock({ id: `rules.${index}`, x: inset, y: top + index * lineHeight, width: panelWidth - 2 * inset, height: lineHeight, text: `• ${line}.`, size: "body", colorKey: "text" })));
    this.openModal(modal);
    this.focus(close);
  }

  /**
   * The Chaos Wheel slice the game is played by, when it spun and this board knows the wheel.
   * @returns {import("@magic8/engine/domain/conditions/ChaosWheel.js").WheelSlice | null}
   */
  #wheelSlice() {
    const sliceId = this.#session?.wheelSlice ?? null;
    return sliceId === null ? null : this.#wheel.slice(sliceId) ?? null;
  }

  /** The sound settings over the board; the match plays on underneath. */
  #showAudioSettings() {
    const audio = this.#audio;
    if (audio === undefined) {
      return;
    }
    this.openModal(buildAudioSettingsModal({ viewport: this.services.viewport, audio, onClose: () => this.#closeAudioSettings(), requestRender: this.services.requestRender }));
  }

  /** Back to the board, its Sound buttons saying how the game now sounds. */
  #closeAudioSettings() {
    this.closeModal();
    this.#rebuild();
  }

  #confirmConcede() {
    this.openModal(
      buildConfirmModal({
        viewport: this.services.viewport,
        title: "Concede the match?",
        message: "The opponent wins immediately.",
        confirmText: "Concede",
        destructive: true,
        onConfirm: () => {
          this.closeModal();
          this.#submit(concede(this.#playerId));
        },
        onCancel: () => this.closeModal(),
      }),
    );
  }

  #confirmLeaveTutorial() {
    this.openModal(
      buildConfirmModal({
        viewport: this.services.viewport,
        title: "Leave the tutorial?",
        message: "You can play it again from Play.",
        confirmText: "Leave",
        onConfirm: () => this.#leave(SceneId.HOME),
        onCancel: () => this.closeModal(),
      }),
    );
  }

  /**
   * The result: the outcome over the two players face to face (who won,
   * who lost, how and when), then what to do next.
   * @param {Snapshot} snapshot
   */
  #showGameOver(snapshot) {
    const { viewport } = this.services;
    const size = viewport.compact ? COMPACT_GAME_OVER : GAME_OVER;
    const modal = new Modal({ id: "gameOver", width: viewport.logicalWidth, height: viewport.logicalHeight, panelWidth: size.width, panelHeight: size.height, onDismiss: () => this.closeModal() });
    const { panel } = modal;
    const width = size.width - 2 * PANEL_INSET;
    const victory = this.#spectating || snapshot.winnerId === this.#playerId;
    panel.add(new Label({ id: "gameOver.title", x: PANEL_INSET, y: size.top, width, height: size.title, text: outcomeFor(snapshot, this.#viewer()), size: "title", weight: "bold", colorKey: victory || snapshot.winnerId === null ? "accentLight" : "danger", glow: true }));
    const buttonsY = size.height - size.foot - size.buttonHeight;
    const tutorial = this.#coach !== null;
    const line = tutorial && snapshot.winnerId === this.#playerId ? "Tutorial complete: you know the basics!" : null;
    const duelTop = size.top + size.title + size.duelGap;
    const duelBottom = buttonsY - size.buttonGap - (line === null ? 0 : size.line);
    panel.add(new MatchResultNode({ id: "gameOver.duel", x: PANEL_INSET, y: duelTop, width, height: duelBottom - duelTop, result: this.#resultFor(snapshot), clock: () => this.#elapsedMs - this.#resultSinceMs }));
    if (line !== null) {
      panel.add(new Label({ x: PANEL_INSET, y: duelBottom, width, height: size.line, text: line, size: "body", weight: "bold", colorKey: "success", fit: true }));
    }
    const buttons = this.#gameOverButtons(snapshot);
    const buttonWidth = (width - (buttons.length - 1) * size.buttonGap) / buttons.length;
    buttons.forEach(({ id, text, variant, enabled, onActivate }, index) => {
      panel.add(new Button({ id, x: PANEL_INSET + index * (buttonWidth + size.buttonGap), y: buttonsY, width: buttonWidth, height: size.buttonHeight, text, variant, enabled, onActivate }));
    });
    this.openModal(modal);
  }

  /**
   * What the result offers next: play again, Home, sharing the game (an online one). A click outside it shows the board.
   * @param {Snapshot} snapshot
   */
  #gameOverButtons(snapshot) {
    return [
      { id: "gameOver.again", text: this.#againText(snapshot), variant: /** @type {const} */ ("primary"), enabled: true, onActivate: () => this.#leave(this.#againScene) },
      { id: "gameOver.menu", text: "Back to Home", variant: /** @type {const} */ ("secondary"), enabled: true, onActivate: () => this.#leave(SceneId.HOME) },
      ...(this.#canShare() ? [{ id: "gameOver.share", text: this.#shared ? "Shared" : "Share", variant: /** @type {const} */ ("secondary"), enabled: !this.#shared, onActivate: () => this.#openShare(snapshot) }] : []),
    ];
  }

  /**
   * Where the result's first button leads, in words: another game, another to watch, the practice after
   * the tutorial, or after a daily challenge its next step (the next challenge, the pack, another try).
   * @param {Snapshot} snapshot
   */
  #againText(snapshot) {
    if (this.#coach !== null) {
      return "Practice vs AI";
    }
    if (this.#spectating || this.#watching) {
      return "Watch another";
    }
    const rival = snapshot.players.find((player) => player.id !== this.#playerId);
    const account = rival === undefined ? null : this.#accountOf(rival.id);
    const step = this.#againScene === SceneId.DAILY && account !== null ? this.#challengeStep(account, outcomeOf(snapshot, this.#playerId)) : null;
    return step ?? "Play again";
  }

  /** Whether the player can share this game: an online one they played, not the tutorial. */
  #canShare() {
    return this.#sharing !== undefined && !this.#spectating && !this.#watching && this.#coach === null && this.#gameId !== null && this.#sharing.canShare(this.#gameId);
  }

  /**
   * The dialog sharing the result as a ping on cur8.fun; Back returns to the result.
   * @param {Snapshot} snapshot
   * @param {import("../board/ShareDialog.js").ShareState} [state]
   */
  #openShare(snapshot, state = { kind: "ready" }) {
    const sharing = this.#sharing;
    const gameId = this.#gameId;
    if (sharing === undefined || gameId === null) {
      return;
    }
    const played = this.#sharedGame(snapshot);
    const dialog = buildShareDialog({ viewport: this.services.viewport, text: sharing.textFor(gameId, played), card: sharing.cardFor(gameId, played), picture: this.#sharePicture, state, onPost: () => void this.#postShare(snapshot), onClose: () => this.#showGameOver(snapshot) });
    this.openModal(dialog);
    if (this.#sharePicture === null) {
      void this.#paintSharePicture(snapshot, state);
    }
  }

  /**
   * Paints the picture that will be posted, then shows it in the dialog in place of the card drawn meanwhile.
   * @param {Snapshot} snapshot
   * @param {import("../board/ShareDialog.js").ShareState} state
   */
  async #paintSharePicture(snapshot, state) {
    const sharing = /** @type {NonNullable<MatchScene["sharing"]>} */ (this.#sharing);
    const painted = await sharing.pictureFor(/** @type {string} */ (this.#gameId), this.#sharedGame(snapshot));
    if (!painted.ok || this.#sharePicture !== null) {
      return;
    }
    this.#sharePicture = painted.value.image;
    if (this.modal?.id === "share" && state.kind !== "posting") {
      this.#openShare(snapshot, state);
    }
  }

  /** @param {Snapshot} snapshot */
  async #postShare(snapshot) {
    const sharing = /** @type {NonNullable<MatchScene["sharing"]>} */ (this.#sharing);
    this.#openShare(snapshot, { kind: "posting" });
    const posted = await sharing.share(/** @type {string} */ (this.#gameId), this.#sharedGame(snapshot));
    if (this.modal?.id !== "share") {
      return;
    }
    if (posted.ok) {
      this.#shared = true;
      this.#showGameOver(snapshot);
    } else {
      this.#openShare(snapshot, { kind: "failed", message: posted.error.message });
    }
  }

  /**
   * The game as a ping tells it, from the player's seat.
   * @param {Snapshot} snapshot
   * @returns {import("../../application/social/GameSharing.js").PlayedGame}
   */
  #sharedGame(snapshot) {
    const me = snapshot.players.find((player) => player.id === this.#playerId);
    const rival = snapshot.players.find((player) => player.id !== this.#playerId);
    const account = rival === undefined ? null : this.#accountOf(rival.id);
    const character = account === null ? null : this.#characterName(account);
    const outcome = outcomeOf(snapshot, this.#playerId);
    const opponent = { name: character ?? account ?? rival?.name ?? "my opponent", account, character: character !== null };
    return { outcome, opponent, turns: snapshot.turnNumber, myLife: Math.max(0, me?.life ?? 0), theirLife: Math.max(0, rival?.life ?? 0) };
  }

  /**
   * The two players as the result shows them: the viewer on the left (a
   * spectator sees the seats as the board does), each with their portrait,
   * name, how they came out of it and the life they ended on.
   * @param {Snapshot} snapshot
   * @returns {import("../board/MatchResultNode.js").MatchResult}
   */
  #resultFor(snapshot) {
    const order = this.#layout === null ? snapshot.players.map((player) => player.id) : [this.#layout.me.id, this.#layout.opponent.id];
    const [left, right] = order.map((playerId) => {
      const player = snapshot.players.find((candidate) => candidate.id === playerId);
      const isViewer = !this.#spectating && playerId === this.#playerId;
      return Object.freeze({
        name: this.#displayName(snapshot, playerId),
        account: this.#accountOf(playerId),
        life: player?.life ?? 0,
        standing: standingOf(snapshot, playerId),
        isViewer,
      });
    });
    return Object.freeze({ left, right, verdict: finishFor(snapshot).toUpperCase(), turn: snapshot.turnNumber });
  }

  /** @param {import("../cards/CardDetail.js").CardLike} card */
  #showInspect(card) {
    const { viewport } = this.services;
    if (viewport.compact) {
      this.#showCompactInspect(card);
      return;
    }
    const lines = statLines(card);
    const stats = lines.length === 0 ? 0 : lines.length * INSPECT_STATS.wideRow + INSPECT_STATS.gap;
    const height = INSPECT.height + stats;
    const x = (INSPECT.width - INSPECT.card.width) / 2;
    const modal = new Modal({ id: "inspect", width: viewport.logicalWidth, height: viewport.logicalHeight, panelWidth: INSPECT.width, panelHeight: height, onDismiss: () => this.closeModal() });
    const { panel } = modal;
    panel.add(new CardDetail({ id: "inspect.card", x, y: 20, width: INSPECT.card.width, height: INSPECT.card.height, card, rarity: this.#rarityOf(card.definitionId ?? card.id ?? "") }));
    if (lines.length > 0) {
      panel.add(new StatBreakdown({ id: "inspect.stats", x, y: 20 + INSPECT.card.height + INSPECT_STATS.gap, width: INSPECT.card.width, lines, rowHeight: INSPECT_STATS.wideRow, size: "body" }));
    }
    panel.add(new Button({ id: "inspect.close", x, y: height - 20 - 48, width: INSPECT.card.width, height: 48, text: "Close", onActivate: () => this.closeModal() }));
    this.openModal(modal);
  }

  /**
   * The inspect view on a phone: the card as tall as the screen allows, Close beside it.
   * @param {import("../cards/CardDetail.js").CardLike} card
   */
  #showCompactInspect(card) {
    const { viewport } = this.services;
    const size = COMPACT_INSPECT;
    const modal = new Modal({ id: "inspect", width: viewport.logicalWidth, height: viewport.logicalHeight, panelWidth: size.width, panelHeight: size.height, onDismiss: () => this.closeModal() });
    const { panel } = modal;
    const margin = (size.height - size.card.height) / 2;
    panel.add(new CardDetail({ id: "inspect.card", x: margin, y: margin, width: size.card.width, height: size.card.height, card, rarity: this.#rarityOf(card.definitionId ?? card.id ?? "") }));
    panel.add(new Button({ id: "inspect.close", x: size.width - margin - size.close.width, y: margin, width: size.close.width, height: size.close.height, text: "Close", onActivate: () => this.closeModal() }));
    const lines = statLines(card);
    if (lines.length > 0) {
      const x = margin + size.card.width + INSPECT_STATS.gap;
      panel.add(new StatBreakdown({ id: "inspect.stats", x, y: margin + size.close.height + INSPECT_STATS.gap, width: size.width - margin - x, lines, rowHeight: INSPECT_STATS.compactRow }));
    }
    this.openModal(modal);
  }

  /** Who is looking at the board. */
  #viewer() {
    return Object.freeze({ playerId: this.#playerId, spectating: this.#spectating, nameOf: (/** @type {Snapshot} */ snapshot, /** @type {string} */ playerId) => this.#displayName(snapshot, playerId) });
  }

  /** @param {string} sceneId */
  #leave(sceneId) {
    this.#session?.stop();
    this.services.navigate(sceneId, sceneId === this.#againScene ? this.#againParams : {});
  }
}

/**
 * What a screen is opened with, when `value` is that; nothing otherwise.
 * @param {unknown} value
 * @returns {Readonly<Record<string, unknown>>}
 */
function paramsOrNone(value) {
  return typeof value === "object" && value !== null ? /** @type {Readonly<Record<string, unknown>>} */ (value) : Object.freeze({});
}

/**
 * @typedef {(snapshot: Snapshot, layout: import("../board/BoardLayout.js").BoardLayout, id: string) => import("@magic8/engine/shared/geometry.js").Rect[]} FocusResolver
 */

/**
 * Where the coach's focus targets lie on the board, by kind (see TutorialCoach's FocusTarget).
 * @type {Readonly<Record<string, FocusResolver>>}
 */
const BOARD_FOCUS = Object.freeze({
  card: (snapshot, layout, id) => (layout.cards[id] === undefined ? [] : [layout.cards[id]]),
  cost: (snapshot, layout, id) => gemRect(snapshot, layout, id, "cost"),
  attack: (snapshot, layout, id) => gemRect(snapshot, layout, id, "attack"),
  health: (snapshot, layout, id) => gemRect(snapshot, layout, id, "health"),
  hud: (snapshot, layout, side) => [seatOn(layout, side).hud],
  life: (snapshot, layout, side) => {
    const crystal = lifeCrystalCentre(seatOn(layout, side).hud);
    return [{ x: crystal.x - crystal.radius, y: crystal.y - crystal.radius, width: 2 * crystal.radius, height: 2 * crystal.radius }];
  },
  mana: (snapshot, layout, side) => resourceRects(seatOn(layout, side).hud, playerOn(snapshot, layout, side)?.resources.max ?? 0),
  hand: (snapshot, layout, side) => handRect(layout, playerOn(snapshot, layout, side)?.hand ?? []),
});

/** How tall the tutorial's line over the table may be: arrows keep clear of it. */
const HINT_ROOM = 56;

/** The focus kinds that are a gem on a card. */
const GEMS = new Set(["cost", "attack", "health"]);

/**
 * @param {import("../board/BoardLayout.js").BoardLayout} layout
 * @param {string} side "mine" or "theirs"
 */
function seatOn(layout, side) {
  return side === "mine" ? layout.me : layout.opponent;
}

/**
 * @param {Snapshot} snapshot
 * @param {import("../board/BoardLayout.js").BoardLayout} layout
 * @param {string} side "mine" or "theirs"
 */
function playerOn(snapshot, layout, side) {
  const seat = seatOn(layout, side);
  return snapshot.players.find((player) => player.id === seat.id);
}

/**
 * What the player has chosen so far, as the coach reads it.
 * @param {MatchInteraction} interaction
 * @returns {import("../../application/tutorial/TutorialCoach.js").Intent}
 */
function coachIntent(interaction) {
  return { pickedCardId: interaction.pickedCardId, targetingCardId: interaction.targetingCardId, attackerIds: interaction.selectedAttackerIds, pendingBlockerId: interaction.pendingBlockerId, blocks: interaction.pendingBlocks };
}

/** @param {import("@magic8/engine/shared/geometry.js").Rect} area */
function centreOf(area) {
  return { x: area.x + area.width / 2, y: area.y + area.height / 2 };
}

/**
 * One gem of a card on the board (its cost, attack or health), as a square round it.
 * @param {Snapshot} snapshot
 * @param {import("../board/BoardLayout.js").BoardLayout} layout
 * @param {string} instanceId
 * @param {"cost" | "attack" | "health"} gem
 * @returns {import("@magic8/engine/shared/geometry.js").Rect[]}
 */
function gemRect(snapshot, layout, instanceId, gem) {
  const slot = layout.cards[instanceId];
  const card = snapshot.players.flatMap((player) => [...(player.hand ?? []), ...player.battlefield]).find((candidate) => candidate.instanceId === instanceId);
  if (slot === undefined || card === undefined) {
    return [];
  }
  const { x, y, radius } = cardFaceLayout(slot, boardFaceProfile(layout.face), card.type)[gem];
  return [{ x: x - radius, y: y - radius, width: 2 * radius, height: 2 * radius }];
}

/**
 * The player's hand on the board: the cards' slots, as one area.
 * @param {import("../board/BoardLayout.js").BoardLayout} layout
 * @param {readonly { instanceId: string }[]} hand
 * @returns {import("@magic8/engine/shared/geometry.js").Rect[]}
 */
function handRect(layout, hand) {
  const slots = hand.map((card) => layout.cards[card.instanceId]).filter((slot) => slot !== undefined);
  if (slots.length === 0) {
    return [];
  }
  const left = Math.min(...slots.map((slot) => slot.x));
  const top = Math.min(...slots.map((slot) => slot.y));
  const right = Math.max(...slots.map((slot) => slot.x + slot.width));
  const bottom = Math.max(...slots.map((slot) => slot.y + slot.height));
  return [{ x: left, y: top, width: right - left, height: bottom - top }];
}

/**
 * Blocks to draw: the ones being assigned plus the ones already declared in the snapshot.
 * @param {Snapshot} snapshot
 * @param {MatchInteraction} interaction
 */
function allBlocks(snapshot, interaction) {
  const declared = snapshot.combat.blocks.flatMap((entry) => entry.blockerIds.map((blockerId) => ({ attackerId: entry.attackerId, blockerId })));
  return [...interaction.pendingBlocks, ...declared];
}

/**
 * Whose battlefield is lit: the active player's, nobody's once the match is over.
 * @param {Snapshot} snapshot
 */
function activeSeatFor(snapshot) {
  return snapshot.isOver ? null : snapshot.activePlayerId;
}

/**
 * A chat line as the battle log and the chat dialog show it: a player's, or (dimmer) a spectator's.
 * @param {import("../../application/online/MatchChat.js").ChatLine} line
 * @returns {import("../board/eventLog.js").LogEntry}
 */
function chatEntry(line) {
  return Object.freeze({ text: `@${line.account}: ${line.text}`, kind: line.from === ChatFrom.PLAYER ? LogKind.CHAT : LogKind.COMMENT });
}

/**
 * The count on the chat button: up to MAX_UNREAD_SHOWN, then "9+".
 * @param {number} unread
 */
function unreadText(unread) {
  return unread > MAX_UNREAD_SHOWN ? `${MAX_UNREAD_SHOWN}+` : String(unread);
}

/** @typedef {Readonly<{ playerId: string, spectating: boolean, nameOf: (snapshot: Snapshot, playerId: string) => string }>} Viewer `nameOf`: a player as the screen names them (a challenge's character by its name, others as @account) */

/**
 * The seat a session with no human player is watched from, if it has one (a replay of the viewer's own game).
 * @param {import("../../application/match/MatchSession.js").MatchSession | import("../../application/online/RemoteMatchSession.js").RemoteMatchSession} session
 */
function viewerIdOf(session) {
  return "viewerId" in session ? session.viewerId : null;
}

/**
 * How fast the session plays, when it is a replay.
 * @param {import("../../application/match/MatchSession.js").MatchSession | import("../../application/online/RemoteMatchSession.js").RemoteMatchSession} session
 */
function paceOf(session) {
  return "pace" in session && session.pace instanceof ReplayPace ? session.pace : null;
}

/**
 * @param {Snapshot} snapshot
 * @param {Viewer} viewer
 */
function bannerFor(snapshot, viewer) {
  if (snapshot.isOver) {
    return outcomeFor(snapshot, viewer);
  }
  let whose = snapshot.activePlayerId === viewer.playerId ? "Your turn" : "Opponent's turn";
  if (viewer.spectating) {
    whose = `${viewer.nameOf(snapshot, snapshot.activePlayerId)}'s turn`;
  }
  return `Turn ${snapshot.turnNumber} · ${whose} · ${phaseName(snapshot.phase)}`;
}

/**
 * @param {Snapshot} snapshot
 * @param {Viewer} viewer
 */
function outcomeFor(snapshot, viewer) {
  if (snapshot.winnerId === null) {
    return "Draw";
  }
  if (viewer.spectating) {
    return `${viewer.nameOf(snapshot, snapshot.winnerId)} wins`;
  }
  return snapshot.winnerId === viewer.playerId ? "Victory" : "Defeat";
}

/**
 * How the end feels to the viewer: a triumph for the winner (and for a
 * spectator, who watches someone win), a defeat for the loser, neither for a draw.
 * @param {Snapshot} snapshot
 * @param {Viewer} viewer
 */
function moodFor(snapshot, viewer) {
  if (snapshot.winnerId === null) {
    return GameOverMood.NEUTRAL;
  }
  return viewer.spectating || snapshot.winnerId === viewer.playerId ? GameOverMood.TRIUMPH : GameOverMood.DEFEAT;
}

/**
 * How the match was settled, in a word or two: the finishing blow, as a fighting game calls it.
 * @param {Snapshot} snapshot
 */
function finishFor(snapshot) {
  const finishes = {
    [GameEndReason.LIFE_DEPLETED]: "Knockout",
    [GameEndReason.CONCEDE]: "Surrender",
    [GameEndReason.DRAW]: "Double knockout",
  };
  return finishes[snapshot.endReason ?? ""] ?? "Match over";
}

/**
 * How a player came out of the match.
 * @param {Snapshot} snapshot
 * @param {string} playerId
 */
function standingOf(snapshot, playerId) {
  if (snapshot.winnerId === null) {
    return Standing.DRAW;
  }
  return snapshot.winnerId === playerId ? Standing.WINNER : Standing.LOSER;
}

/** @param {import("../../application/audio/AudioSettings.js").AudioSettings} settings */
function soundLabel(settings) {
  return settings.muted ? "Muted" : "Sound";
}

/** @param {string} phase */
function phaseName(phase) {
  return phase.toLowerCase().replaceAll("_", " ");
}

/**
 * The rules that hold only in this game, as its snapshot carries them (none for most games).
 * @param {Snapshot} snapshot
 * @returns {readonly import("../../application/match/describeCondition.js").PlainCondition[]}
 */
function conditionsOf(snapshot) {
  return /** @type {any} */ (snapshot).conditions ?? [];
}

/**
 * The online game a session plays (null: a local one).
 * @param {object} session
 * @returns {string | null}
 */
function gameIdOf(session) {
  return "gameId" in session && typeof session.gameId === "string" ? session.gameId : null;
}

/**
 * How the game ended for a player, as a shared game tells it.
 * @param {{ winnerId: string | null }} snapshot
 * @param {string} playerId
 * @returns {import("../../application/social/pingText.js").Outcome}
 */
function outcomeOf(snapshot, playerId) {
  if (snapshot.winnerId === null) {
    return "draw";
  }
  return snapshot.winnerId === playerId ? "win" : "loss";
}
