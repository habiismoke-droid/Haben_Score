require('dotenv').config();
const express = require('express');
const path = require('path');
const app = express();
const PORT = process.env.PORT || 3000;
const TOKEN = process.env.FOOTBALL_DATA_TOKEN;
const API = 'https://api.football-data.org/v4';

app.use(express.static(path.join(__dirname, 'public')));

async function footballData(endpoint) {
  if (!TOKEN) {
    const err = new Error('The football data API token has not been configured. Add FOOTBALL_DATA_TOKEN to your .env file.');
    err.status = 503;
    throw err;
  }
  const response = await fetch(`${API}${endpoint}`, {
    headers: { 'X-Auth-Token': TOKEN, 'Accept': 'application/json' }
  });
  if (!response.ok) {
    const details = await response.text();
    const err = new Error(`Football data provider returned ${response.status}. ${details.slice(0, 180)}`);
    err.status = response.status;
    throw err;
  }
  return response.json();
}

app.get('/api/health', (_req, res) => res.json({ ok: true, configured: Boolean(TOKEN) }));

app.get('/api/matches', async (req, res) => {
  try {
    const today = new Date();
    const dateFrom = req.query.dateFrom || today.toISOString().slice(0, 10);
    const nextWeek = new Date(today); nextWeek.setDate(today.getDate() + 7);
    const dateTo = req.query.dateTo || nextWeek.toISOString().slice(0, 10);
    const data = await footballData(`/matches?dateFrom=${encodeURIComponent(dateFrom)}&dateTo=${encodeURIComponent(dateTo)}`);
    res.json({ matches: (data.matches || []).map(m => ({
      id: m.id, competition: m.competition?.name || 'Football', code: m.competition?.code || '',
      utcDate: m.utcDate, status: m.status, matchday: m.matchday,
      home: m.homeTeam?.name || 'Home team', away: m.awayTeam?.name || 'Away team',
      homeCrest: m.homeTeam?.crest || '', awayCrest: m.awayTeam?.crest || '',
      homeScore: m.score?.fullTime?.home, awayScore: m.score?.fullTime?.away
    })) });
  } catch (e) { res.status(e.status || 502).json({ error: e.message }); }
});

const allowedCompetitions = new Set(['PL', 'PD', 'BL1', 'SA', 'CL']);
app.get('/api/standings/:code', async (req, res) => {
  const code = String(req.params.code).toUpperCase();
  if (!allowedCompetitions.has(code)) return res.status(400).json({ error: 'Unsupported competition code.' });
  try {
    const data = await footballData(`/competitions/${code}/standings`);
    const table = data.standings?.find(s => s.type === 'TOTAL')?.table || data.standings?.[0]?.table || [];
    res.json({ competition: data.competition?.name || code, table: table.map(row => ({
      position: row.position, team: row.team?.name, crest: row.team?.crest,
      played: row.playedGames, won: row.won, drawn: row.draw, lost: row.lost,
      goalsFor: row.goalsFor, goalsAgainst: row.goalsAgainst, goalDifference: row.goalDifference, points: row.points
    })) });
  } catch (e) { res.status(e.status || 502).json({ error: e.message }); }
});

app.get('*', (_req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));
app.listen(PORT, () => console.log(`HabenScore running at http://localhost:${PORT}`));
