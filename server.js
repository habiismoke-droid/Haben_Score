require('dotenv').config();

const express = require('express');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;
const TOKEN = process.env.FOOTBALL_DATA_TOKEN;
const API = 'https://api.football-data.org/v4';

app.use(express.static(path.join(__dirname, 'public')));

const cache = new Map();

// Football API request.
async function footballData(endpoint, extraHeaders = {}) {
  if (!TOKEN) {
    const err = new Error('Football API token is not configured.');
    err.status = 503;
    throw err;
  }

  const response = await fetch(`${API}${endpoint}`, {
    headers: {
      'X-Auth-Token': TOKEN,
      'Accept': 'application/json',
      ...extraHeaders
    }
  });

  if (!response.ok) {
    const details = await response.text();

    const err = new Error(
      `Football API error ${response.status}: ${details.slice(0, 180)}`
    );

    err.status = response.status;
    throw err;
  }

  return response.json();
}

// Cached API requests.
async function cachedData(
  key,
  endpoint,
  ttl = 60000,
  extraHeaders = {}
) {
  const now = Date.now();
  const saved = cache.get(key);

  if (saved && now - saved.time < ttl) {
    return saved.data;
  }

  const data = await footballData(endpoint, extraHeaders);

  cache.set(key, {
    time: now,
    data
  });

  return data;
}

// Standard error response.
function handleError(res, error) {
  console.error(error.message);

  res.status(error.status || 502).json({
    error: error.message
  });
}

// Available competitions.
async function getCompetitions() {
  const data = await cachedData(
    'competitions',
    '/competitions',
    600000
  );

  return (data.competitions || [])
    .filter(c => c.code)
    .map(c => ({
      id: c.id,
      code: c.code,
      name: c.name,
      area: c.area?.name || '',
      emblem: c.emblem || '',
      type: c.type || ''
    }));
}

// API health.
app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    configured: Boolean(TOKEN),
    version: '2.1'
  });
});

// Football areas.
app.get('/api/areas', async (_req, res) => {
  try {
    const data = await cachedData(
      'areas',
      '/areas',
      86400000
    );

    res.json({
      areas: data.areas || []
    });

  } catch (e) {
    handleError(res, e);
  }
});

// Competitions.
app.get('/api/competitions', async (_req, res) => {
  try {
    const competitions = await getCompetitions();

    res.json({ competitions });

  } catch (e) {
    handleError(res, e);
  }
});

// All matches or competition matches.
app.get('/api/matches', async (req, res) => {
  try {
    const today = new Date();

    const dateFrom =
      req.query.dateFrom || today.toISOString().slice(0, 10);

    const nextWeek = new Date(today);
    nextWeek.setDate(today.getDate() + 7);

    const dateTo =
      req.query.dateTo || nextWeek.toISOString().slice(0, 10);

    const code = String(
      req.query.competition || ''
    ).toUpperCase();

    let endpoint =
      `/matches?dateFrom=${encodeURIComponent(dateFrom)}` +
      `&dateTo=${encodeURIComponent(dateTo)}`;

    if (code) {
      const competitions = await getCompetitions();

      const selected = competitions.find(
        c => c.code === code
      );

      if (!selected) {
        return res.status(400).json({
          error: 'Competition unavailable on this API account.'
        });
      }

      endpoint =
        `/competitions/${encodeURIComponent(code)}/matches` +
        `?dateFrom=${encodeURIComponent(dateFrom)}` +
        `&dateTo=${encodeURIComponent(dateTo)}`;
    }

    const data = await cachedData(
      `matches-${endpoint}`,
      endpoint,
      30000
    );

    const matches = (data.matches || []).map(m => {
      const score = m.score || {};

      const scoreOptions = [
        score.fullTime,
        score.regularTime,
        score.halfTime
      ];

      const currentScore = scoreOptions.find(
        s => s && s.home != null && s.away != null
      ) || {};

      return {
        id: m.id,

        competition: m.competition?.name || 'Football',
        code: m.competition?.code || code,

        utcDate: m.utcDate,
        status: m.status,
        minute: m.minute || null,

        matchday: m.matchday,

        home: m.homeTeam?.name || 'Home team',
        away: m.awayTeam?.name || 'Away team',

        homeTeamId: m.homeTeam?.id,
        awayTeamId: m.awayTeam?.id,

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
    handleError(res, e);
  }
});

// League standings.
app.get('/api/standings/:code', async (req, res) => {
  try {
    const code = req.params.code.toUpperCase();

    const competitions = await getCompetitions();

    if (!competitions.some(c => c.code === code)) {
      return res.status(400).json({
        error: 'Competition unavailable.'
      });
    }

    const data = await cachedData(
      `standings-${code}`,
      `/competitions/${encodeURIComponent(code)}/standings`,
      120000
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
        teamId: row.team?.id,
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
    handleError(res, e);
  }
});

// Competition top scorers.
app.get('/api/scorers/:code', async (req, res) => {
  try {
    const code = req.params.code.toUpperCase();

    const competitions = await getCompetitions();

    if (!competitions.some(c => c.code === code)) {
      return res.status(400).json({
        error: 'Competition unavailable.'
      });
    }

    const data = await cachedData(
      `scorers-${code}`,
      `/competitions/${encodeURIComponent(code)}/scorers`,
      300000
    );

    res.json({
      competition: data.competition?.name || code,

      scorers: (data.scorers || []).map((item, index) => ({
        position: index + 1,

        playerId: item.player?.id,
        name: item.player?.name,
        nationality: item.player?.nationality,

        team: item.team?.name,
        teamCrest: item.team?.crest,

        played: item.playedMatches,
        goals: item.goals,
        assists: item.assists,
        penalties: item.penalties
      }))
    });

  } catch (e) {
    handleError(res, e);
  }
});

// Team details and squad.
app.get('/api/teams/:id', async (req, res) => {
  try {
    const id = Number(req.params.id);

    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({
        error: 'Invalid team ID.'
      });
    }

    const data = await cachedData(
      `team-${id}`,
      `/teams/${id}`,
      600000
    );

    res.json({
      id: data.id,
      name: data.name,
      shortName: data.shortName,
      crest: data.crest,

      area: data.area?.name || '',
      founded: data.founded,
      venue: data.venue,

      coach: data.coach || null,

      squad: (data.squad || []).map(player => ({
        id: player.id,
        name: player.name,
        position: player.position,
        nationality: player.nationality,
        shirtNumber: player.shirtNumber,
        dateOfBirth: player.dateOfBirth
      }))
    });

  } catch (e) {
    handleError(res, e);
  }
});

// Detailed match: lineups, substitutes, goals and events.
app.get('/api/match/:id', async (req, res) => {
  try {
    const id = Number(req.params.id);

    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({
        error: 'Invalid match ID.'
      });
    }

    const unfoldHeaders = {
      'X-Unfold-Lineups': 'true',
      'X-Unfold-Bookings': 'true',
      'X-Unfold-Subs': 'true',
      'X-Unfold-Goals': 'true'
    };

    const m = await cachedData(
      `match-${id}-detailed`,
      `/matches/${id}`,
      30000,
      unfoldHeaders
    );

    function formatTeam(team) {
      return {
        id: team?.id,
        name: team?.name,
        crest: team?.crest,

        formation: team?.formation || null,
        coach: team?.coach || null,

        lineup: team?.lineup || [],
        bench: team?.bench || [],

        statistics: team?.statistics || null
      };
    }

    res.json({
      id: m.id,

      competition: m.competition?.name,
      utcDate: m.utcDate,
      status: m.status,
      minute: m.minute,

      venue: m.venue,

      homeTeam: formatTeam(m.homeTeam),
      awayTeam: formatTeam(m.awayTeam),

      score: m.score,

      goals: m.goals || [],
      bookings: m.bookings || [],
      substitutions: m.substitutions || [],

      referees: m.referees || []
    });

  } catch (e) {
    handleError(res, e);
  }
});

// Homepage and unknown API routes.
app.use((req, res) => {
  if (req.path.startsWith('/api/')) {
    return res.status(404).json({
      error: 'API endpoint not found.'
    });
  }

  res.sendFile(
    path.join(__dirname, 'public', 'index.html')
  );
});

app.listen(PORT, () => {
  console.log(`HABENSCORE 2.1 running on port ${PORT}`);
});
