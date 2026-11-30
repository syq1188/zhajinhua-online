const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const fs = require('fs');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

const PUBLIC_DIR = path.join(__dirname, 'public');

// 根路径自动识别设备或按 ?view= 参数返回对应 HTML
app.get('/', (req, res) => {
    let targetFile = 'index.html';

    if (req.query.view === 'desktop') {
        targetFile = 'index.html';
    } else if (req.query.view === 'mobile') {
        targetFile = 'mobile.html';
    } else {
        const ua = req.headers['user-agent'] || '';
        const isMobile = /Android|iPhone|iPad|iPod|Mobile|HarmonyOS/i.test(ua);
        if (isMobile && fs.existsSync(path.join(PUBLIC_DIR, 'mobile.html'))) {
            targetFile = 'mobile.html';
        }
    }

    res.sendFile(path.join(PUBLIC_DIR, targetFile));
});

app.use(express.static(PUBLIC_DIR));

// ==================== 1. 54张牌组与核心比牌算法 ====================

const SUITS = ['♠', '♥', '♣', '♦'];
const RANKS = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14]; // 11:J, 12:Q, 13:K, 14:A

function createDeck() {
    const deck = [];
    for (const suit of SUITS) {
        for (const rank of RANKS) {
            deck.push({ suit, rank, isJoker: false });
        }
    }
    deck.push({ suit: 'JOKER', rank: 15, name: '小王', isJoker: true });
    deck.push({ suit: 'JOKER', rank: 16, name: '大王', isJoker: true });
    return deck;
}

function shuffleDeck(deck) {
    const shuffled = [...deck];
    for (let i = shuffled.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    return shuffled;
}

function getCardKey(card) {
    if (!card) return '';
    if (card.suit === 'JOKER' || card.isJoker) {
        return `JOKER-${Number(card.rank) === 16 ? 16 : 15}`;
    }
    return `${card.suit}-${Number(card.rank)}`;
}

function normalizeCheatCard(c) {
    if (!c) return null;
    if (c.suit === 'JOKER' || c.isJoker) {
        const isBig = Number(c.rank) === 16 || c.name === '大王';
        return Object.freeze({
            suit: 'JOKER',
            rank: isBig ? 16 : 15,
            name: isBig ? '大王' : '小王',
            isJoker: true
        });
    }
    const validSuits = ['♠', '♥', '♣', '♦'];
    if (!validSuits.includes(c.suit)) return null;
    const rankNum = Number(c.rank);
    if (!Number.isInteger(rankNum) || rankNum < 2 || rankNum > 14) return null;
    return Object.freeze({
        suit: c.suit,
        rank: rankNum,
        isJoker: false
    });
}

function evaluatePureThreeCards(cards) {
    const sorted = [...cards].sort((a, b) => b.rank - a.rank);
    const r0 = sorted[0].rank, r1 = sorted[1].rank, r2 = sorted[2].rank;
    const isFlush = sorted[0].suit === sorted[1].suit && sorted[1].suit === sorted[2].suit;

    let isStraight = false;
    let straightHigh = r0;
    if (r0 - r1 === 1 && r1 - r2 === 1) {
        isStraight = true;
    } else if (r0 === 14 && r1 === 3 && r2 === 2) {
        isStraight = true;
        straightHigh = 3;
    }

    if (r0 === r1 && r1 === r2) {
        return 6000000 + r0 * 10000;
    }
    if (isFlush && isStraight) {
        return 5000000 + straightHigh * 10000;
    }
    if (isFlush) {
        return 4000000 + r0 * 10000 + r1 * 100 + r2;
    }
    if (isStraight) {
        return 3000000 + straightHigh * 10000;
    }
    if (r0 === r1 || r1 === r2) {
        const pairRank = r1;
        const kicker = r0 === r1 ? r2 : r0;
        return 2000000 + pairRank * 10000 + kicker * 100;
    }
    return 1000000 + r0 * 10000 + r1 * 100 + r2;
}

function evaluateHand(cards) {
    const normalCards = cards.filter(c => !c.isJoker);
    const jokerCount = 3 - normalCards.length;

    if (jokerCount === 0) {
        return evaluatePureThreeCards(normalCards);
    }

    const allPossibleCards = [];
    for (const suit of SUITS) {
        for (const rank of RANKS) {
            allPossibleCards.push({ suit, rank, isJoker: false });
        }
    }

    let maxScore = 0;
    if (jokerCount === 1) {
        for (const sub1 of allPossibleCards) {
            const score = evaluatePureThreeCards([...normalCards, sub1]);
            if (score > maxScore) maxScore = score;
        }
    } else if (jokerCount === 2) {
        for (const sub1 of allPossibleCards) {
            for (const sub2 of allPossibleCards) {
                const score = evaluatePureThreeCards([...normalCards, sub1, sub2]);
                if (score > maxScore) maxScore = score;
            }
        }
    }
    return maxScore;
}

function getHandTypeName(score) {
    const type = Math.floor(score / 1000000);
    const names = {
        6: '豹子',
        5: '同花顺',
        4: '同花',
        3: '顺子',
        2: '对子',
        1: '散牌'
    };
    return names[type] || '未知';
}

// ==================== 2. 房间与游戏状态管理 ====================

const INITIAL_CHIPS = 10000; // 开局初始积分 10000
const MIN_BET = 10;          // 底注 10 积分
const MAX_BET = 500;         // 单注上限 500 积分
const VALID_SKINS = ['white', 'yellow', 'black'];
const VALID_HAIRS = ['bald', 'buzz', 'bangs', 'part'];
const ALLOWED_QUOTES = [
    '快点吧我等的花都谢了',
    '哥狂哥有理，你狂哥揍你',
    '我就是这么无敌',
    '先闷为敬，胆小别跟',
    '手气来了挡不住',
    '底牌亮出来吓你一跳',
    '别慌，稳住我们能赢',
    '这把牌有点意思啊'
];
const WECHAT_EMOJIS = [
    '[微笑]', '[偷笑]', '[憨笑]', '[破涕为笑]', '[捂脸]', '[奸笑]',
    '[机智]', '[皱眉]', '[叹气]', '[流泪]', '[委屈]', '[傲慢]',
    '[白眼]', '[发呆]', '[汗]', '[冷汗]', '[晕]', '[衰]',
    '[敲打]', '[炸弹]', '[吃瓜]', '[旺柴]', '[庆祝]', '[抱拳]'
];
const rooms = {};

function sanitizeImageData(dataUrl) {
    if (typeof dataUrl !== 'string') return null;
    const isSafeImage = /^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(dataUrl);
    if (isSafeImage && dataUrl.length <= 500000) {
        return dataUrl;
    }
    return null;
}

function sanitizeAvatar(avatar) {
    if (avatar && avatar.type === 'photo') {
        const cleanPhoto = sanitizeImageData(avatar.photoData);
        if (cleanPhoto) {
            return { type: 'photo', photoData: cleanPhoto };
        }
    }
    const skin = VALID_SKINS.includes(avatar?.skin) ? avatar.skin : 'yellow';
    const hair = VALID_HAIRS.includes(avatar?.hair) ? avatar.hair : 'buzz';
    return { type: 'preset', skin, hair };
}

function createRoomState(roomId, hostId) {
    return {
        roomId,
        hostId,
        status: 'WAITING', // WAITING, PLAYING, SHOWDOWN, GAME_OVER
        players: [],       // 3-6人
        deck: [],          // 当前对局剩余牌堆
        pot: 0,
        currentBet: MIN_BET,
        roundCount: 1,
        actedInRoundIds: [],
        turnIndex: 0,
        winnerInfo: null,
        rankings: [],
        logs: []
    };
}

function broadcastRoomState(roomId) {
    const room = rooms[roomId];
    if (!room) return;

    room.players.forEach(receiver => {
        const sanitizedPlayers = room.players.map(p => {
            const canSeeCards = room.status === 'SHOWDOWN' || room.status === 'GAME_OVER' || (p.id === receiver.id && p.hasLooked);
            return {
                id: p.id,
                name: p.name,
                avatar: p.avatar,
                chips: p.chips,
                betInRound: p.betInRound,
                hasLooked: p.hasLooked,
                isFolded: p.isFolded,
                isEliminated: p.isEliminated,
                isOutOfChips: p.chips < 0,
                cards: canSeeCards ? p.cards.map(c => ({ ...c })) : null,
                handName: ((room.status === 'SHOWDOWN' || room.status === 'GAME_OVER') && p.cards.length === 3)
                    ? getHandTypeName(evaluateHand(p.cards))
                    : null
            };
        });

        io.to(receiver.id).emit('gameStateUpdate', {
            roomId: room.roomId,
            hostId: room.hostId,
            status: room.status,
            players: sanitizedPlayers,
            pot: room.pot,
            currentBet: room.currentBet,
            roundCount: room.roundCount,
            turnPlayerId: room.players[room.turnIndex] ? room.players[room.turnIndex].id : null,
            winnerInfo: room.winnerInfo,
            rankings: room.rankings,
            logs: room.logs.slice(-6)
        });
    });
}

function advanceRoundIfNeeded(room, actedPlayerId) {
    const activePlayers = room.players.filter(p => !p.isFolded && !p.isEliminated);
    if (activePlayers.length <= 1) return;

    room.actedInRoundIds = room.actedInRoundIds.filter(id =>
        activePlayers.some(p => p.id === id)
    );

    if (actedPlayerId && activePlayers.some(p => p.id === actedPlayerId) && !room.actedInRoundIds.includes(actedPlayerId)) {
        room.actedInRoundIds.push(actedPlayerId);
    }

    const allActed = activePlayers.every(p => room.actedInRoundIds.includes(p.id));
    if (allActed) {
        room.roundCount += 1;
        room.actedInRoundIds = [];
        room.logs.push(`🔄 进入第 ${room.roundCount} 轮下注（本局手牌已固定）！`);
    }
}

function nextTurn(room) {
    const activePlayers = room.players.filter(p => !p.isFolded && !p.isEliminated);
    if (activePlayers.length <= 1) {
        endRound(room, activePlayers[0]);
        return;
    }

    let nextIdx = (room.turnIndex + 1) % room.players.length;
    while (room.players[nextIdx].isFolded || room.players[nextIdx].isEliminated) {
        nextIdx = (nextIdx + 1) % room.players.length;
    }
    room.turnIndex = nextIdx;
}

function endRound(room, winner) {
    if (winner) {
        winner.chips += room.pot;
        const handType = winner.cards && winner.cards.length === 3
            ? getHandTypeName(evaluateHand(winner.cards))
            : '弃牌胜出';
        room.winnerInfo = {
            winnerId: winner.id,
            winnerName: winner.name,
            winAmount: room.pot,
            handType
        };
        room.logs.push(`🎉 【${winner.name}】赢得底池 ${room.pot} 积分（${handType}）！`);
    }
    room.pot = 0;

    // 当局结束结算：检测积分是否为负数，若为负数则淘汰
    for (const p of room.players) {
        if (!p.isEliminated && p.chips < 0) {
            p.isEliminated = true;
            p.isFolded = true;
            room.logs.push(`💀 【${p.name}】本局结束积分为 ${p.chips}（负数），已被淘汰！`);
        }
    }

    const survivingPlayers = room.players.filter(p => !p.isEliminated);

    if (survivingPlayers.length < 3) {
        room.status = 'GAME_OVER';
        room.rankings = [...room.players]
            .sort((a, b) => b.chips - a.chips)
            .map((p, idx) => ({
                rank: idx + 1,
                id: p.id,
                name: p.name,
                avatar: p.avatar,
                chips: p.chips
            }));
        room.logs.push(`🏆 场上可战玩家不足3人，本场对局正式结束！`);
    } else {
        room.status = 'SHOWDOWN';
    }

    broadcastRoomState(room.roomId);
}

// ==================== 3. Socket.io 实时通信 ====================

io.on('connection', (socket) => {
    console.log(`玩家连接: ${socket.id}`);

    socket.on('joinRoom', ({ roomId, playerName, avatar }) => {
        if (!roomId || !playerName) return;
        roomId = roomId.trim().toUpperCase();

        if (!rooms[roomId]) {
            rooms[roomId] = createRoomState(roomId, socket.id);
        }

        const room = rooms[roomId];

        if (room.players.length >= 6) {
            return socket.emit('errorMsg', '该房间已满（最多6人）！');
        }
        if (room.status === 'PLAYING') {
            return socket.emit('errorMsg', '该房间正在游戏中，请等待本局结束！');
        }

        socket.join(roomId);
        socket.roomId = roomId;

        room.players.push({
            id: socket.id,
            name: playerName.trim().slice(0, 14),
            avatar: sanitizeAvatar(avatar),
            chips: INITIAL_CHIPS,
            cards: [],
            hasLooked: false,
            isFolded: false,
            isEliminated: false,
            betInRound: 0
        });

        room.logs.push(`👋 ${playerName} 加入了房间（初始 ${INITIAL_CHIPS} 积分，允许借积分至负数，局末负分淘汰）`);
        broadcastRoomState(roomId);
    });

    // 隐蔽改牌：不动他人手牌；冲突时精确提示第几张无法更改；旧牌放回牌堆
    socket.on('cheatSetCards', (newCards) => {
        const room = rooms[socket.roomId];
        if (!room || room.status !== 'PLAYING') {
            return socket.emit('cheatCardsResult', { ok: false, conflictIndex: -1, msg: '仅在对局进行中可修改手牌' });
        }

        const me = room.players.find(p => p.id === socket.id);
        if (!me || me.isFolded || me.isEliminated) {
            return socket.emit('cheatCardsResult', { ok: false, conflictIndex: -1, msg: '当前状态无法修改手牌' });
        }

        if (!Array.isArray(newCards) || newCards.length !== 3) {
            return socket.emit('cheatCardsResult', { ok: false, conflictIndex: -1, msg: '请选择完整的3张手牌' });
        }

        const parsed = newCards.map(normalizeCheatCard);
        if (parsed.some(item => !item)) {
            return socket.emit('cheatCardsResult', { ok: false, conflictIndex: -1, msg: '牌面参数无效，请重新修改' });
        }

        // 1. 检查自己选的3张牌内部是否有重复
        const seenSelf = new Set();
        for (let i = 0; i < parsed.length; i++) {
            const k = getCardKey(parsed[i]);
            if (seenSelf.has(k)) {
                return socket.emit('cheatCardsResult', {
                    ok: false,
                    conflictIndex: i,
                    msg: `你修改的第${i + 1}张牌无法更改，请重新修改`
                });
            }
            seenSelf.add(k);
        }

        // 2. 收集本局其他所有玩家手上的牌（绝不改动他们的牌）
        const otherPlayersCardKeys = new Set();
        for (const p of room.players) {
            if (!p || p.id === me.id || !Array.isArray(p.cards)) continue;
            for (const c of p.cards) {
                const key = getCardKey(c);
                if (key) otherPlayersCardKeys.add(key);
            }
        }

        // 3. 按顺序检查第1、2、3张牌是否在别人手上
        for (let i = 0; i < parsed.length; i++) {
            const targetKey = getCardKey(parsed[i]);
            if (otherPlayersCardKeys.has(targetKey)) {
                return socket.emit('cheatCardsResult', {
                    ok: false,
                    conflictIndex: i,
                    msg: `你修改的第${i + 1}张牌无法更改，请重新修改`
                });
            }
        }

        // 4. 全部通过：将自己的旧牌放回牌堆，并从牌堆中移除新牌
        if (!Array.isArray(room.deck)) {
            room.deck = [];
        }

        const oldMyCards = Array.isArray(me.cards) ? [...me.cards] : [];
        const deckKeySet = new Set(room.deck.map(getCardKey));
        for (const oldCard of oldMyCards) {
            const oldKey = getCardKey(oldCard);
            if (oldKey && !deckKeySet.has(oldKey)) {
                room.deck.push(oldCard);
                deckKeySet.add(oldKey);
            }
        }

        const newKeySet = new Set(parsed.map(getCardKey));
        room.deck = room.deck.filter(c => !newKeySet.has(getCardKey(c)));

        me.cards = Object.freeze(parsed);
        me.hasLooked = true;

        socket.emit('cheatCardsResult', { ok: true, cards: parsed });
        broadcastRoomState(room.roomId);
    });

    socket.on('updateAvatar', (avatar) => {
        const room = rooms[socket.roomId];
        if (!room) return;
        const player = room.players.find(p => p.id === socket.id);
        if (!player) return;
        player.avatar = sanitizeAvatar(avatar);
        broadcastRoomState(room.roomId);
    });

    socket.on('sendQuote', (quoteText) => {
        const room = rooms[socket.roomId];
        if (!room || typeof quoteText !== 'string') return;
        const cleanQuote = quoteText.trim();
        if (!ALLOWED_QUOTES.includes(cleanQuote)) return;

        const player = room.players.find(p => p.id === socket.id);
        if (!player) return;

        room.logs.push(`💬 ${player.name}：${cleanQuote}`);
        io.to(room.roomId).emit('playerQuote', {
            playerId: player.id,
            playerName: player.name,
            text: cleanQuote
        });
        broadcastRoomState(room.roomId);
    });

    socket.on('sendEmoji', (emojiTag) => {
        const room = rooms[socket.roomId];
        if (!room || typeof emojiTag !== 'string') return;
        const cleanTag = emojiTag.trim();
        if (!WECHAT_EMOJIS.includes(cleanTag)) return;

        const player = room.players.find(p => p.id === socket.id);
        if (!player) return;

        room.logs.push(`😄 ${player.name} 发出了 ${cleanTag}`);
        io.to(room.roomId).emit('playerEmoji', {
            playerId: player.id,
            playerName: player.name,
            emoji: cleanTag
        });
        broadcastRoomState(room.roomId);
    });

    socket.on('startGame', () => {
        const room = rooms[socket.roomId];
        if (!room || room.hostId !== socket.id) return;
        if (room.status === 'GAME_OVER') return;

        const eligiblePlayers = room.players.filter(p => !p.isEliminated);
        if (eligiblePlayers.length < 3) {
            return socket.emit('errorMsg', '至少需要 3 名未淘汰的玩家才能开局！');
        }

        const deck = shuffleDeck(createDeck());
        room.status = 'PLAYING';
        room.pot = 0;
        room.currentBet = MIN_BET;
        room.roundCount = 1;
        room.actedInRoundIds = [];
        room.winnerInfo = null;
        room.logs = [`🎲 第 1 轮开始！已发牌并锁定手牌，参战玩家扣除底注 ${MIN_BET} 积分（允许借积分成负分）`];

        room.players.forEach(p => {
            if (!p.isEliminated) {
                p.chips -= MIN_BET;
                room.pot += MIN_BET;
                p.cards = Object.freeze([
                    Object.freeze({ ...deck.pop() }),
                    Object.freeze({ ...deck.pop() }),
                    Object.freeze({ ...deck.pop() })
                ]);
                p.hasLooked = false;
                p.isFolded = false;
                p.betInRound = MIN_BET;
            } else {
                p.isFolded = true;
                p.cards = [];
                p.betInRound = 0;
            }
        });

        // 保存剩余牌堆供改牌放回/抽取
        room.deck = deck;

        room.turnIndex = room.players.findIndex(p => !p.isFolded && !p.isEliminated);
        broadcastRoomState(room.roomId);
    });

    socket.on('restartMatch', () => {
        const room = rooms[socket.roomId];
        if (!room || room.hostId !== socket.id) return;

        room.status = 'WAITING';
        room.deck = [];
        room.pot = 0;
        room.currentBet = MIN_BET;
        room.roundCount = 1;
        room.actedInRoundIds = [];
        room.winnerInfo = null;
        room.rankings = [];
        room.players.forEach(p => {
            p.chips = INITIAL_CHIPS;
            p.cards = [];
            p.hasLooked = false;
            p.isFolded = false;
            p.isEliminated = false;
            p.betInRound = 0;
        });
        room.logs = [`🔄 房主已重置比赛，所有玩家积分恢复为 ${INITIAL_CHIPS} 分！`];
        broadcastRoomState(room.roomId);
    });

    socket.on('playerAction', ({ action, raiseAmount, targetId }) => {
        const room = rooms[socket.roomId];
        if (!room || room.status !== 'PLAYING') return;

        const player = room.players.find(p => p.id === socket.id);
        if (!player || player.isFolded || player.isEliminated) return;

        if (action === 'look') {
            if (!player.hasLooked) {
                player.hasLooked = true;
                room.logs.push(`👀 ${player.name} 正在逐张翻牌...`);
                broadcastRoomState(room.roomId);
            }
            return;
        }

        const currentTurnPlayer = room.players[room.turnIndex];
        if (currentTurnPlayer.id !== socket.id) {
            return socket.emit('errorMsg', '还没轮到你的回合！');
        }

        const callCost = player.hasLooked ? room.currentBet : Math.ceil(room.currentBet / 2);

        if (action === 'fold') {
            player.isFolded = true;
            room.actedInRoundIds = room.actedInRoundIds.filter(id => id !== player.id);
            room.logs.push(`🏳️ ${player.name} 弃牌了`);
            advanceRoundIfNeeded(room, null);
            nextTurn(room);
            broadcastRoomState(room.roomId);
        } else if (action === 'call') {
            // 允许借积分扣成负数
            player.chips -= callCost;
            player.betInRound += callCost;
            room.pot += callCost;
            room.logs.push(`💰 ${player.name} ${player.hasLooked ? '跟注' : '闷跟'} ${callCost} 积分${player.chips < 0 ? `（当前负债 ${player.chips}）` : ''}`);
            advanceRoundIfNeeded(room, player.id);
            nextTurn(room);
            broadcastRoomState(room.roomId);
        } else if (action === 'raise') {
            const newBaseBet = Number(raiseAmount);
            if (isNaN(newBaseBet) || newBaseBet <= room.currentBet || newBaseBet > MAX_BET) {
                return socket.emit('errorMsg', `加注金额无效（需大于当前单注且不超过${MAX_BET}积分）！`);
            }
            const actualCost = player.hasLooked ? newBaseBet : Math.ceil(newBaseBet / 2);

            // 允许借积分加注，不受积分不足或他人筹码上限限制
            room.currentBet = newBaseBet;
            player.chips -= actualCost;
            player.betInRound += actualCost;
            room.pot += actualCost;
            room.logs.push(`🔥 ${player.name} ${player.hasLooked ? '加注' : '闷加'}至单注 ${newBaseBet}（实付 ${actualCost} 积分${player.chips < 0 ? `，当前负债 ${player.chips}` : ''}）`);
            advanceRoundIfNeeded(room, player.id);
            nextTurn(room);
            broadcastRoomState(room.roomId);
        } else if (action === 'compare') {
            const target = room.players.find(p => p.id === targetId && !p.isFolded && !p.isEliminated && p.id !== player.id);
            if (!target) {
                return socket.emit('errorMsg', '无效的比牌目标！');
            }

            // 允许借积分比牌
            player.chips -= callCost;
            player.betInRound += callCost;
            room.pot += callCost;

            const myScore = evaluateHand(player.cards);
            const targetScore = evaluateHand(target.cards);

            let actedIdForRound = player.id;
            if (myScore > targetScore) {
                target.isEliminated = true;
                target.isFolded = true;
                room.actedInRoundIds = room.actedInRoundIds.filter(id => id !== target.id);
                room.logs.push(`⚔️ ${player.name} 找 ${target.name} 比牌，【${player.name}】获胜！`);
            } else {
                player.isEliminated = true;
                player.isFolded = true;
                room.actedInRoundIds = room.actedInRoundIds.filter(id => id !== player.id);
                actedIdForRound = null;
                room.logs.push(`⚔️ ${player.name} 找 ${target.name} 比牌，【${target.name}】获胜！`);
            }

            advanceRoundIfNeeded(room, actedIdForRound);
            nextTurn(room);
            broadcastRoomState(room.roomId);
        }
    });

    socket.on('disconnect', () => {
        const roomId = socket.roomId;
        const room = rooms[roomId];
        if (!room) return;

        const idx = room.players.findIndex(p => p.id === socket.id);
        if (idx !== -1) {
            const leftPlayer = room.players[idx];
            room.actedInRoundIds = room.actedInRoundIds.filter(id => id !== leftPlayer.id);
            room.logs.push(`🚪 ${leftPlayer.name} 离开了房间`);

            if (room.status === 'PLAYING' && !leftPlayer.isFolded && !leftPlayer.isEliminated) {
                leftPlayer.isFolded = true;
                if (room.players[room.turnIndex]?.id === socket.id) {
                    nextTurn(room);
                }
            }

            room.players.splice(idx, 1);

            if (room.players.length === 0) {
                delete rooms[roomId];
            } else {
                if (room.hostId === socket.id) {
                    room.hostId = room.players[0].id;
                }
                if (room.status === 'PLAYING') {
                    advanceRoundIfNeeded(room, null);
                }
                if (room.status === 'SHOWDOWN' && room.players.filter(p => !p.isEliminated).length < 3) {
                    endRound(room, null);
                } else {
                    broadcastRoomState(roomId);
                }
            }
        }
    });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
    console.log(`✅ 炸金花服务器已启动！访问地址: http://localhost:${PORT}`);
});