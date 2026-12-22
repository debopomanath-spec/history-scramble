const socket = io();
let state = null;
let order = [];
let hasSubmitted = false;

const $ = id => document.getElementById(id);
function show(name) {
  document.querySelectorAll('.screen').forEach(screen => screen.classList.toggle('active', screen.id === name));
  $('roomBadge').classList.toggle('hidden', name === 'welcome');
}
function flashError(id, message) { $(id).textContent = message || ''; }

$('createForm').addEventListener('submit', event => {
  event.preventEventDefault?.();
  event.preventDefault();
  socket.emit('room:create', { name: $('createName').value }, response => {
    if (!response.ok) flashError('welcomeError', response.message);
  });
});
$('joinForm').addEventListener('submit', event => {
  event.preventDefault();
  socket.emit('room:join', { name: $('joinName').value, code: $('roomCode').value }, response => {
    if (!response.ok) flashError('welcomeError', response.message);
  });
});

['maxPlayers','difficulty','timeLimit','rounds'].forEach(id => {
  $(id).addEventListener('change', () => socket.emit('room:settings', {
    maxPlayers: Number($('maxPlayers').value),
    difficulty: $('difficulty').value,
    timeLimit: Number($('timeLimit').value),
    rounds: Number($('rounds').value)
  }));
});
$('startButton').addEventListener('click', () => socket.emit('game:start', {}, response => {
  if (!response.ok) flashError('welcomeError', response.message);
}));
$('submitButton').addEventListener('click', () => {
  if (hasSubmitted) return;
  socket.emit('round:submit', { round: state.round, order }, response => {
    if (!response.ok) flashError('gameError', response.message);
  });
});
$('nextButton').addEventListener('click', () => socket.emit('round:next'));
$('againButton').addEventListener('click', () => socket.emit('game:again'));

function moveCard(index, delta) {
  const next = index + delta;
  if (next < 0 || next >= order.length) return;
  [order[index], order[next]] = [order[next], order[index]];
  renderCards();
}
function renderCards() {
  const eventsById = new Map((state.mine?.events || []).map(event => [event.id, event]));
  $('cardList').innerHTML = order.map((id, index) => {
    const event = eventsById.get(id);
    return `<article class="event-card">
      <span class="number">${index + 1}</span>
      <span>${event.text}</span>
      <span class="moves">
        <button aria-label="Move up" ${index === 0 ? 'disabled' : ''} onclick="moveCard(${index},-1)">▲</button>
        <button aria-label="Move down" ${index === order.length - 1 ? 'disabled' : ''} onclick="moveCard(${index},1)">▼</button>
      </span>
    </article>`;
  }).join('');
}
window.moveCard = moveCard;

function tick() {
  if (!state?.roundInfo || state.phase !== 'playing') return;
  const left = Math.max(0, Math.ceil((state.roundInfo.deadline - Date.now()) / 1000));
  $('timer').textContent = left;
}
setInterval(tick, 250);

socket.on('state', next => {
  state = next;
  $('roomBadge').textContent = next.code;
  if (next.phase === 'lobby') {
    show('lobby');
    $('lobbyCode').textContent = next.code;
    $('players').innerHTML = next.players.map(player =>
      `<span class="player-chip ${player.isHost ? 'host' : ''}">${player.name}${player.isHost ? ' · HOST' : ''}</span>`
    ).join('');
    $('settings').classList.toggle('hidden', !next.you?.isHost);
  } else if (next.phase === 'intro') {
    show('game');
    order = [];
    hasSubmitted = false;
    $('roundLabel').textContent = `ROUND ${next.round}`;
    $('gameStatus').textContent = 'Memorize the stories';
    $('timer').textContent = '...';
    $('cardList').innerHTML = '';
  } else if (next.phase === 'playing') {
    show('game');
    $('roundLabel').textContent = `ROUND ${next.round}`;
    $('gameStatus').textContent = 'Earliest to latest';
    if (next.mine && !order.length) order = next.mine.events.map(event => event.id);
    if (next.mine?.status === 'completed') hasSubmitted = true;
    else hasSubmitted = false;
    $('submitButton').disabled = hasSubmitted;
    $('submitButton').innerHTML = hasSubmitted ? 'Order locked <b>✓</b>' : 'Submit order <b>→</b>';
    renderCards();
  } else if (next.phase === 'results' || next.phase === 'finished') {
    show('results');
    const result = next.results;
    $('resultsRound').textContent = next.phase === 'finished' ? 'FINAL RESULTS' : `ROUND ${result?.round || next.round}`;
    $('resultsTitle').textContent = next.phase === 'finished' ? `Winner: ${next.winner?.join(' & ') || 'No winner'}` : 'Round complete';
    $('resultRows').innerHTML = (result?.rows || []).map(row =>
      `<div class="result-row">
        <span class="rank">${row.rank || '-'}</span>
        <strong>${row.name}</strong>
        <span>${row.status === 'completed' ? (row.timeMs / 1000).toFixed(2) + ' sec' : row.status}</span>
        <span>${row.attempts} tries</span>
      </div>`
    ).join('');
    $('nextButton').classList.toggle('hidden', next.phase === 'finished' || !next.you?.isHost);
    $('againButton').classList.toggle('hidden', next.phase !== 'finished' || !next.you?.isHost);
  }
});
