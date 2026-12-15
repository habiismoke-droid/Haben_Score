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
    const err = new Error('Football data API token is not configured.');
    err.status = 503;
    throw err;
  }

  const response = await fetch(`${API}${endpoint}`, {
    headers: {
      'X-Auth-Token': TOKEN,
      'Accept': 'application/json'
    }
  });

  if (!response.ok) {
    const details = await response.text();
    const err = new Error(
      `Football data provider returned ${response.status}. ${details.slice(0, 180)}`
    );
    err.status = response.status;
    throw err;
  }

  return response.json();
}

// Cache the competitions list to reduce API requests.
let competitionsCache = null;
let competitionsCacheTime = 0;

async function getCompetitions() {
  const now = Date.now();

  if (competitionsCache && now - competitionsCacheTime < 10 * 60 * 1000) {
    return competitionsCache;
  }

  const data = await footballData('/competitions');

  competitionsCache = (data.competitions || [])
    .filter(c => c.code)
    .map(c => ({
      id: c.id,
      code: c.code,
      name: c.name,
      area: c.area?.name || '',
      emblem: c.emblem || '',
      type: c.type || ''
    }));

  competitionsCacheTime = now;
  return competitionsCache;
}

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    configured: Boolean(TOKEN)
  });
});

// List competitions available to your API account.
app.get('/api/competitions', async (_req, res) => {
  try {
    const competitions = await getCompetitions();
    res.json({ competitions });
  } catch (e) {
    res.status(e.status || 502).json({ error: e.message });
  }
});

// Get matches, optionally filtered by competition code.
app.get('/api/matches', async (req, res) => {
  try {
    const today = new Date();
    const dateFrom = req.query.dateFrom || today.toISOString().slice(0, 10);

    const nextWeek = new Date(today);
    nextWeek.setDate(today.getDate() + 7);

    const dateTo = req.query.dateTo || nextWeek.toISOString().slice(0, 10);

    let endpoint =
      `/matches?dateFrom=${encodeURIComponent(dateFrom)}` +
      `&dateTo=${encodeURIComponent(dateTo)}`;

    const selectedCode = String(req.query.competition || '').toUpperCase();

    if (selectedCode) {
      const competitions = await getCompetitions();
      const selected = competitions.find(c => c.code === selectedCode);

      if (!selected) {
        return res.status(400).json({
          error: 'This competition is not available on your API account.'
        });
      }

      endpoint =
        `/competitions/${selected.code}/matches` +
        `?dateFrom=${encodeURIComponent(dateFrom)}` +
        `&dateTo=${encodeURIComponent(dateTo)}`;
    }

    const data = await footballData(endpoint);

    const matches = (data.matches || []).map(m => {
      const score = m.score || {};

      const currentScore =
        score.fullTime ||
        score.regularTime ||
        score.halfTime ||
        {};

      return {
        id: m.id,
        competition: m.competition?.name || 'Football',
        code: m.competition?.code || selectedCode || '',

        utcDate: m.utcDate,
        status: m.status,
        minute: m.minute || null,
        matchday: m.matchday,

        home: m.homeTeam?.name || 'Home team',
        away: m.awayTeam?.name || 'Away team',

        homeCrest: m.homeTeam?.crest || '',
        awayCrest: m.awayTeam?.crest || '',

        homeScore: currentScore.home ?? null,
        awayScore: currentScore.away ?? null,

        goals: (m.goals || []).map(goal => ({
          minute: goal.minute,
          team: goal.team?.name || '',
          scorer: goal.scorer?.name || ''
        }))
      };
    });

    res.json({ matches });

  } catch (e) {
    res.status(e.status || 502).json({
      error: e.message
    });
  }
});

// Get standings for available competitions.
app.get('/api/standings/:code', async (req, res) => {
  const code = String(req.params.code).toUpperCase();

  try {
    const competitions = await getCompetitions();
    const selected = competitions.find(c => c.code === code);

    if (!selected) {
      return res.status(400).json({
        error: 'This competition is not available on your API account.'
      });
    }

    const data = await footballData(
      `/competitions/${encodeURIComponent(code)}/standings`
    );

    const table =
      data.standings?.find(s => s.type === 'TOTAL')?.table ||
      data.standings?.[0]?.table ||
      [];

    res.json({
      competition: data.competition?.name || code,

      table: table.map(row => ({
        position: row.position,
        team: row.team?.name,
        crest: row.team?.crest,

        played: row.playedGames,
        won: row.won,
        drawn: row.draw,
        lost: row.lost,

        goalsFor: row.goalsFor,
        goalsAgainst: row.goalsAgainst,
        goalDifference: row.goalDifference,
        points: row.points
      }))
    });

  } catch (e) {
    res.status(e.status || 502).json({
      error: e.message
    });
  }
});

app.get('*', (_req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.listen(PORT, () => {
  console.log(`HabenScore running at http://localhost:${PORT}`);
});
