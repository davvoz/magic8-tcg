# 30 — La ruota del Chaos

**Stato:** 2026-11-29. Nel branch `season-3`, da pubblicare al lancio di Season 3. Motore, server, client, IA, news di stagione e misure fatti.

Prima del primo turno di una partita gira una ruota, che si ferma su **una regola valida per tutta la partita e per entrambi i giocatori**: creature che costano meno, più vita, una mano più grande e così via. Più di una volta su tre si ferma su **Calm** e la partita è normale. È la meccanica di stagione di Season 3, *Wheel of Fate*.

## Decisioni

| Decisione | Perché |
|---|---|
| La ruota gira **all'inizio** e la regola vale **per tutta la partita**. | Si capisce subito ed è annunciata prima di giocare. Per il motore una regola che cambia a metà partita sarebbe un concetto nuovo, mentre una regola fissa esiste già: è una **condizione di partita** (doc 24, *Le condizioni dei boss*). |
| Ogni fetta vale **per entrambi** i giocatori. | Con il jackpot in palio la ranked non può dare un bonus a uno solo. Una regola uguale per tutti è un bonus o un malus a seconda del mazzo, non della fortuna. |
| La ruota è **sempre attiva**, con una fetta grande di **Calm** (40%). | Fa parte del rito d'inizio partita. Calm lascia spazio alle partite "pulite" e rende un evento le altre fette. |
| Gira in **casual, ranked e practice**. **Non** gira nelle **sfide** (né contro i personaggi né al boss) e nelle partite **automatiche**. | Le sfide hanno già la loro progressione e il boss porta la sua regola: una regola a caso in più lì non aveva senso. Una partita automatica (doc 23) la gioca l'IA da sola: non c'è nessuno a vedere la ruota. |
| La fetta la estrae **il server** quando crea la partita, e la sua regola finisce nel `cond` di `GAME_CREATED`. | Replay, riconnessione, spettatori e IA giocano già con le condizioni registrate: non serve altro al protocollo, e una partita senza fetta (o con Calm) ha esattamente il record di prima. |
| Nella practice la fetta la estrae il **browser** da un seme suo, e il resoconto la nomina. | La practice si gioca nel browser e il server la rigioca dal seme (doc 09). Nessuno controlla che il browser abbia girato onestamente, e non serve: la fetta vale per entrambi e la practice serve solo ad aprire la ranked. |
| Le fette sono **dati** (`data/rules/chaos-wheel.json`), con un peso ciascuna. | Si possono bilanciare a metà stagione senza toccare il codice, e la partita registra quale fetta è uscita. |

## Le fette

I pesi sommano a 100, quindi si leggono come percentuali.

| Fetta | Peso | Regola |
|---|---|---|
| **Calm** | 40 | nessuna: partita normale |
| Bloodlust | 7 | le creature entrano con +1/+0 |
| Fortress | 6 | le creature entrano con +0/+2 |
| Ancient Forest | 6 | le creature costano 1 in meno |
| Arcane Surge | 8 | le magie costano 1 in meno |
| Forbidden Library | 4 | una carta in più pescata a ogni inizio turno |
| Plenty | 7 | 2 carte in più nella mano iniziale |
| Spring of Life | 7 | a inizio turno chi gioca guadagna 1 vita |
| Titans' Duel | 5 | 10 vite in più all'inizio |
| Curse of the Grave | 5 | le magie costano 1 in più |
| Stampede | 5 | le creature entrano con travolgere (trample) |

Ogni regola usa un tipo di condizione che il motore conosce già (`enter_stats`, `cost`, `extra_draw`, `starting_hand`, `turn_start`, `starting_life`, `keyword`). Una fetta nuova di quei tipi è solo una riga del file.

**Tolte dopo la misura:** *Frenzy* (rapidità a tutte le creature) e *Scorched Earth* (−1 vita a inizio turno). Vedi *Bilanciamento*.

## Cosa vede il giocatore

- **Al tavolo**, dopo il lancio della moneta: il tavolo si oscura, la ruota entra sotto il titolo *Chaos Wheel* (*One rule for this match, for both players*), gira, rallenta e si ferma con il puntatore dorato sulla fetta. Sotto la ruota una targa scrive il nome della fetta che passa sotto il puntatore, quindi i nomi scorrono mentre gira e l'ultimo è il risultato. Quando la ruota si ferma la fetta si solleva e si illumina, il nome diventa d'oro e sotto compare la regola. Il verdetto resta a schermo circa 4 secondi, poi tutto sfuma e la partita comincia. **Suono**: come la linguetta di una ruota della fortuna sui pioli, ogni spicchio che passa sotto il puntatore fa un tic secco (`SoundCue.WHEEL_TICK`, `wheelPatches.js`), fitti mentre la ruota corre (non più di uno ogni 28 ms) e uno alla volta mentre rallenta; quando compare la regola suona l'accordo del verdetto della moneta. Mentre la ruota gira non si può giocare niente, come durante la moneta. Su telefono la ruota è più piccola e ci sta intera.
- **Il disegno** segue lo stile del gioco, oro su scuro. Le fette con una regola hanno, a turno, tinte profonde delle fazioni. *Calm* è divisa in spicchi di ardesia scura, larghi circa come le altre fette e sparsi fra loro, così non diventa mezza ruota vuota; le probabilità restano i pesi del file (`wheelSectors`). Ci sono divisori sottili d'oro, un bordo scuro con borchie e tacche incise, mozzo e puntatore d'oro con una gemma, e dietro un cerchio di rune che gira al contrario. Ogni nome è scritto lungo il raggio e rimpicciolito finché ci sta. La targa è di pietra, con gli angoli dipinti dei pannelli. Il pannello laterale, mentre gira, dice *Spinning the Chaos Wheel…*.
- **Anteprima**: `tools/preview/?scene=match&wheel=titans_duel` mostra l'apertura di una partita in cui la ruota si ferma su quella fetta. Con `&freeze=4200` la scena resta ferma a quel punto, in millisecondi, per uno screenshot.
- **Durante la partita** il pulsante *Rules* accanto al registro (c'è quando la fetta ha una regola) mette la fetta in cima: *• Chaos Wheel: Titans' Duel.*, poi la regola a parole (*• Everyone starts with 10 more life.*).
- **Rientrando** in una partita già iniziata (riconnessione, spettatore) la ruota non si rivede: lo spin si mostra solo all'apertura, come la moneta. *Rules* ricorda comunque la fetta.
- **Info**: *Ways to play* spiega la ruota, *Challenges* dice che nelle sfide non gira.
- **What's new** di Season 3: una pagina dedicata con la ruota vera, che entra girando, con gli stessi tic della partita, e si ferma su una fetta.

## Come funziona

- **Motore** (`packages/engine/src/domain/conditions/ChaosWheel.js`): legge e controlla il file (fette con id, nome, testo, peso da 1 a 1000 e regola facoltativa, che deve essere una condizione valida senza `players`; modalità; niente id ripetuti). Estrae una fetta da una fonte casuale (`spin`, un intero in `0..totalWeight-1` mappato sulle fette in ordine) e trasforma la fetta nelle condizioni per i giocatori della partita (`conditionsOf`). `ChaosWheel.STILL` non gira da nessuna parte.
- **Server**: `readServerContent` legge il file e `app.js` lo controlla all'avvio (un file sbagliato ferma il server). `GameService.stageGame` fa girare la ruota se la partita non porta condizioni sue e la sua modalità è fra quelle della ruota. Estrae con `ChaChaRandom` da 32 byte del CSPRNG, unisce la regola alle condizioni della partita (quindi a `GAME_CREATED`) e salva la fetta in `games.wheel` (migrazione `027_chaos_wheel.sql`). La vista della partita, per i giocatori e per gli spettatori, porta `wheel`. Una partita ricostruita dopo un riavvio tiene la sua fetta, anche se nel frattempo il file è cambiato. `PracticeService` rigioca una practice con la regola della fetta che il resoconto nomina (`wheel`); rifiuta una fetta che la ruota non ha, o una ruota che non gira per la practice. Un resoconto senza `wheel` (un browser vecchio) si rigioca con le regole normali, come prima.
- **Client**: il manifest carica il file. Senza file, o con un file sbagliato, la practice si gioca senza ruota e nessuna fetta viene mostrata. `MatchSetupService.createMatch({ wheelSeed })` estrae la fetta, la passa al motore e la mette nella trascrizione. `MatchSession` e `RemoteMatchSession` espongono `wheelSlice` e `openingSpin`: la fetta da mostrare mentre l'apertura è ancora da vedere. `WheelSpin` (stato dell'animazione) e `ChaosWheelNode` (il disegno) seguono lo schema di `CoinFlip` e `CoinTossNode`, e `MatchScene` li mette in fila dopo la moneta. La pagina `wheel` delle news (`SeasonNewsShow`) disegna la stessa ruota con `paintWheelDisc`.
- **IA**: le condizioni passano dal motore, quindi SearchAi le simula da sola e BasicAi legge i costi già modificati nello snapshot. Non è servito toccare l'IA.

## Bilanciamento

`tools/simulate.js --wheel=each` gioca il round robin dei dieci mazzi dell'IA una volta per fetta, ogni partita con quella fetta. Per ogni fetta stampa il winrate di ogni mazzo e lo **scarto massimo** rispetto a Calm.

**Prima misura** (BasicAi, 12 partite per coppia, 216 partite per mazzo e per fetta, ±7 punti): uno scarto fino a circa 12 punti è rumore.

| Fetta | Scarto massimo | Nota |
|---|---|---|
| Frenzy | **31%** | Kael dal 45% al 76%, Thessaly dal 39% al 23%; partite di 9.8 turni invece di 16.6 |
| Scorched Earth | **19%** | favorisce Ember (Kael 65%, Sira 68%) |
| Forbidden Library | 15% | al limite |
| le altre | 6–15% | — |

**Correzioni:** Frenzy e Scorched Earth tolte; Forbidden Library da 6 a 4. Il peso liberato va a Calm (da 35 a 40) e alle fette più neutre (Arcane Surge, Bloodlust, Plenty, Spring of Life).

**Misura finale** (mazzi dell'IA di Season 3): vedi la tabella in `docs/engine/ARCHITECTURE.md`, *Season 3*.

**Da tenere d'occhio:** il primo giocatore vince circa il 68–70% delle partite fra le IA, con o senza ruota e con BasicAi come con SearchAi. La ruota non cambia questo dato, che va guardato a parte sulle partite vere.

## Test

| Dove | Cosa |
|---|---|
| `engine/test/domain/chaosWheel.test.js` | il file del gioco è valido e ogni sua fetta prepara e gioca una partita; estrazione per pesi e deterministica dal seme; la regola vale per tutti; Calm non porta regole; un file sbagliato è rifiutato con il percorso del problema |
| `server/test/gameplay/chaosWheel.test.js` | fetta salvata, registrata in `GAME_CREATED` per entrambi i posti, giocata dal motore e mandata ai giocatori; Calm; niente spin in una modalità che la ruota non nomina, né in una partita con condizioni sue; la ruota del gioco non gira nelle sfide; i pesi; il riavvio; la ruota del gioco; la practice con fetta, senza fetta, con una fetta sbagliata o non della practice |
| `client/test/rendering/chaosWheel.test.js` | la practice estrae dal seme, gioca con la regola e la mette nella trascrizione; la sessione online prende la fetta dalla vista e la mostra solo all'apertura; `WheelSpin` si ferma sulla fetta, per ogni fetta del gioco; `ChaosWheelNode` disegna titolo, nomi e verdetto e blocca il tavolo; `MatchScene` gira la ruota dopo la moneta, poi fa iniziare la partita, e *Rules* nomina la fetta |
| `client/test/rendering/seasonNews.test.js`, `application/seasonNews.test.js` | la pagina `wheel` disegna la ruota del gioco (o solo il testo, senza la ruota) e suona una volta; il file di Season 3 è valido |
